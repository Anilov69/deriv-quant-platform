/**
 * Pure statistics, volatility-surface inversion, multi-horizon term-structure
 * optimization, discrete-time Greeks, and risk math for Page 06 (The Quant Desk).
 *
 * Deterministic and side-effect free: only public Deriv types are imported.
 */
import type { ContractOffer, Quote, Tick } from "@/deriv";

export type QuantFamily = "volatility" | "drift" | "jump";
export type QuantDurationUnit = "t" | "s" | "m";
export type QuantContractKind = "NOTOUCH" | "ONETOUCH" | "RANGE" | "UPORDOWN" | "CALL" | "PUT";
export type QuantRegimeId = 1 | 2 | 3 | 4;
export type QuantHorizonMode = "auto" | "5t" | "8t" | "10t" | "12t" | "15t" | "20t" | "15s" | "30s" | "60s";

export const QUANT_HORIZON_MODES: readonly QuantHorizonMode[] = [
  "auto",
  "5t",
  "8t",
  "10t",
  "12t",
  "15t",
  "20t",
  "15s",
  "30s",
  "60s",
];

export interface QuantMarket {
  symbol: string;
  label: string;
  family: QuantFamily;
  nominalAnnualVol: number;
}

export const QUANT_UNIVERSE: readonly QuantMarket[] = [
  { symbol: "1HZ10V", label: "1HZ10V", family: "volatility", nominalAnnualVol: 0.1 },
  { symbol: "1HZ25V", label: "1HZ25V", family: "volatility", nominalAnnualVol: 0.25 },
  { symbol: "1HZ50V", label: "1HZ50V", family: "volatility", nominalAnnualVol: 0.5 },
  { symbol: "1HZ75V", label: "1HZ75V", family: "volatility", nominalAnnualVol: 0.75 },
  { symbol: "1HZ100V", label: "1HZ100V", family: "volatility", nominalAnnualVol: 1.0 },
  { symbol: "JD10", label: "JD10", family: "jump", nominalAnnualVol: 0.1 },
  { symbol: "JD25", label: "JD25", family: "jump", nominalAnnualVol: 0.25 },
  { symbol: "JD50", label: "JD50", family: "jump", nominalAnnualVol: 0.5 },
  { symbol: "JD75", label: "JD75", family: "jump", nominalAnnualVol: 0.75 },
  { symbol: "JD100", label: "JD100", family: "jump", nominalAnnualVol: 1.0 },
] as const;

export const QUANT_SYMBOLS: readonly string[] = QUANT_UNIVERSE.map((market) => market.symbol);
export const QUANT_BUFFER_SIZE = 150;
export const QUANT_SEED_COUNT = 120;
export const QUANT_STAGGER_MS = 280;
export const QUANT_ATR_FAST = 15;
export const QUANT_ATR_SLOW = 100;
export const QUANT_ER_WINDOW = 30;
export const QUANT_HURST_WINDOW = 100;
export const QUANT_JUMP_LOOKBACK = 100;
export const QUANT_JUMP_MULTIPLE = 18;
export const QUANT_JUMP_ATR_MULTIPLE = 3.5;
export const QUANT_PRIOR_WEIGHT = 20;
export const QUANT_MIN_STAKE = 0.35;
export const QUANT_STAKE_STEP = 0.05;
export const QUANT_MAX_STAKE = 1.5;
export const QUANT_BALANCE_STAKE_PCT = 0.025;
export const QUANT_KELLY_UNLOCK_PNL = 0.5;
export const QUANT_DEFAULT_MIN_EV = 6;
export const QUANT_MIN_EV_FLOOR = 2;
export const QUANT_MAX_EV_FLOOR = 20;
export const QUANT_DEFAULT_CAPTURE_PCT = 62;
export const QUANT_CAPTURE_FLOOR = 40;
export const QUANT_CAPTURE_CEILING = 90;
export const QUANT_TRAILING_ARM_PCT = 0.35;
export const QUANT_TRAILING_LOCK_RATIO = 0.78;
export const QUANT_AUTO_STOP_LOSS = 2.1;
export const QUANT_AUTO_TAKE_PROFIT = 3;
export const QUANT_COOLDOWN_MS = 1800;
export const QUANT_BREAKER_MIN_TRADES = 15;
export const QUANT_BREAKER_DROP = 0.15;
export const QUANT_BREAKER_WINDOW = 20;

const SECONDS_PER_YEAR = 31_536_000;
const MIN_RANGE = 1e-12;

export function quantMarket(symbol: string): QuantMarket | null {
  return QUANT_UNIVERSE.find((market) => market.symbol === symbol) ?? null;
}

export function quantFamily(symbol: string): QuantFamily | null {
  return quantMarket(symbol)?.family ?? null;
}

export function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

export function roundToStep(value: number, step: number): number {
  const safe = step > 0 ? step : 0.01;
  return Math.round((value + Number.EPSILON) / safe) * safe;
}

export function roundStake(value: number): number {
  return Number(Math.max(QUANT_MIN_STAKE, roundToStep(value, QUANT_STAKE_STEP)).toFixed(2));
}

export function round2(value: number): number {
  return Number(value.toFixed(2));
}

function finite(value: number): boolean {
  return Number.isFinite(value);
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

function absoluteChanges(prices: readonly number[]): number[] {
  const changes: number[] = [];
  for (let index = 1; index < prices.length; index += 1) {
    changes.push(Math.abs(prices[index] - prices[index - 1]));
  }
  return changes;
}

function signedChanges(prices: readonly number[]): number[] {
  const diffs: number[] = [];
  for (let index = 1; index < prices.length; index += 1) {
    diffs.push(prices[index] - prices[index - 1]);
  }
  return diffs;
}

function average(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let total = 0;
  for (const value of values) total += value;
  return total / values.length;
}

function atrAt(prices: readonly number[], period: number): number {
  if (prices.length < 2) return 0;
  const changes = absoluteChanges(prices.slice(Math.max(0, prices.length - period - 1)));
  return average(changes);
}

function atrRatioAt(prices: readonly number[]): number | null {
  if (prices.length < QUANT_ATR_SLOW + 1) return null;
  const slow = atrAt(prices, QUANT_ATR_SLOW);
  if (slow <= MIN_RANGE) return 1;
  return atrAt(prices, QUANT_ATR_FAST) / slow;
}

/**
 * Hurst exponent proxy using a single-window rescaled-range estimator on
 * the last 100 log returns.
 */
export function hurstExponentProxy(prices: readonly number[]): number | null {
  if (prices.length < QUANT_HURST_WINDOW + 1) return null;
  const sample = prices.slice(-(QUANT_HURST_WINDOW + 1));
  const returns: number[] = [];
  for (let index = 1; index < sample.length; index += 1) {
    const prior = sample[index - 1];
    if (prior <= 0 || sample[index] <= 0) continue;
    returns.push(Math.log(sample[index] / prior));
  }
  if (returns.length < 20) return null;
  const mean = average(returns);
  let cumulative = 0;
  let rangeMax = -Infinity;
  let rangeMin = Infinity;
  let squared = 0;
  for (const value of returns) {
    cumulative += value - mean;
    rangeMax = Math.max(rangeMax, cumulative);
    rangeMin = Math.min(rangeMin, cumulative);
    squared += (value - mean) ** 2;
  }
  const range = rangeMax - rangeMin;
  const deviation = Math.sqrt(squared / returns.length);
  if (!finite(range) || !finite(deviation) || range <= MIN_RANGE || deviation <= MIN_RANGE) return 0.5;
  const hurst = Math.log(range / deviation) / Math.log(returns.length);
  return finite(hurst) ? clamp(hurst, 0, 1) : 0.5;
}

export interface QuantFeatures {
  samples: number;
  ready: boolean;
  spot: number;
  atr15: number;
  atr100: number;
  atrRatio: number | null;
  efficiency30: number | null;
  hurst: number | null;
  medianTickRange: number;
  ticksSinceJump: number | null;
  jumpDirection: -1 | 0 | 1;
  price30Ago: number | null;
  change30: number | null;
  impulse: number;
  atr15Prior: number;
  impulseVsAtr: number;
  priorAtrRatio: number | null;
  /** Extended multi-horizon microstructure metrics (optional for legacy test fixtures). */
  impulse3?: number;
  impulse3VsAtr?: number;
  efficiency3?: number;
  jumpMagnitudeAtr?: number;
}

/**
 * Bayesian-shrunk per-tick realized volatility with conjugate prior weight N_0 = 20
 * anchored to the index's nominal structural volatility + 100-tick trimmed RMS.
 */
export function bayesianShrunkVolatility(
  prices: readonly number[],
  symbol?: string,
  priorWeight = QUANT_PRIOR_WEIGHT,
): { sigmaRealized: number; sigmaPrior: number; sigmaFast: number } {
  if (prices.length < 2) {
    return { sigmaRealized: 0, sigmaPrior: 0, sigmaFast: 0 };
  }
  const diffs = signedChanges(prices);
  const absDiffs = diffs.map((d) => Math.abs(d));
  const med = median(absDiffs);
  const jumpCutoff = med > MIN_RANGE ? med * 6.0 : Infinity;
  // Filter isolated Poisson jumps on JD* so diffusive sigma is not corrupted by a single 20x jump spike
  const cleanDiffs = diffs.filter((d) => Math.abs(d) <= jumpCutoff);
  const usableDiffs = cleanDiffs.length >= 5 ? cleanDiffs : diffs;

  const fastTail = usableDiffs.slice(-25);
  const n = fastTail.length;
  const fastMean = average(fastTail);
  const fastVar = n > 0 ? fastTail.reduce((sum, d) => sum + (d - fastMean) ** 2, 0) / n : 0;
  const sigmaFast = Math.sqrt(Math.max(0, fastVar));

  const slowTail = usableDiffs.slice(-100);
  const slowMean = average(slowTail);
  const slowVar = slowTail.length > 0 ? slowTail.reduce((sum, d) => sum + (d - slowMean) ** 2, 0) / slowTail.length : fastVar;
  const sigmaSlow = Math.sqrt(Math.max(0, slowVar));

  const spot = prices[prices.length - 1] ?? 0;
  const market = symbol ? quantMarket(symbol) : null;
  const sigmaNominal =
    market && spot > 0 ? spot * (market.nominalAnnualVol / Math.sqrt(SECONDS_PER_YEAR)) : sigmaSlow;

  const sigmaPrior =
    sigmaSlow > MIN_RANGE && sigmaNominal > MIN_RANGE
      ? 0.7 * sigmaSlow + 0.3 * sigmaNominal
      : Math.max(sigmaSlow, sigmaNominal);

  const shrunkVar = (n * fastVar + priorWeight * sigmaPrior ** 2) / Math.max(1, n + priorWeight);
  const sigmaRealized = Math.sqrt(Math.max(0, shrunkVar));
  return { sigmaRealized, sigmaPrior, sigmaFast };
}

export function computeQuantFeatures(ticks: readonly Tick[]): QuantFeatures {
  const clean = ticks.filter((tick) => finite(tick.quote) && tick.quote > 0).slice(-QUANT_BUFFER_SIZE);
  const prices = clean.map((tick) => tick.quote);
  const samples = prices.length;
  const spot = samples > 0 ? prices[prices.length - 1] : 0;
  const changes = absoluteChanges(prices);
  const atr15 = average(changes.slice(-QUANT_ATR_FAST));
  const atr100 = average(changes.slice(-QUANT_ATR_SLOW));
  const atrRatio =
    samples >= QUANT_ATR_SLOW + 1 ? (atr100 <= MIN_RANGE ? 1 : atr15 / atr100) : null;

  let efficiency30: number | null = null;
  if (samples > QUANT_ER_WINDOW) {
    const start = prices[samples - QUANT_ER_WINDOW - 1];
    const net = Math.abs(spot - start);
    const travelled = changes.slice(-QUANT_ER_WINDOW).reduce((total, value) => total + value, 0);
    efficiency30 = travelled <= MIN_RANGE ? 0 : clamp(net / travelled, 0, 1);
  }

  let impulse3 = 0;
  let efficiency3 = 0;
  if (samples >= 4) {
    const spot3Ago = prices[samples - 4];
    impulse3 = spot - spot3Ago;
    const path3 = changes.slice(-3).reduce((sum, v) => sum + v, 0);
    efficiency3 = path3 > MIN_RANGE ? clamp(Math.abs(impulse3) / path3, 0, 1) : 0;
  }

  const hurst = hurstExponentProxy(prices);
  const windowChanges = changes.slice(-QUANT_JUMP_LOOKBACK);
  const medianTickRange = median(windowChanges);
  const medianJumpGate = medianTickRange * QUANT_JUMP_MULTIPLE;
  let jumpIndex = -1;
  let jumpDirection: -1 | 0 | 1 = 0;
  let jumpMagnitudeAtr = 0;

  if (medianTickRange > MIN_RANGE) {
    for (let index = 0; index < changes.length; index += 1) {
      const localSlice = changes.slice(Math.max(0, index - QUANT_ATR_FAST), index);
      const localAtr = localSlice.length >= 5 ? average(localSlice) : atr100;
      const qualifiesMedian = medianJumpGate > MIN_RANGE && changes[index] >= medianJumpGate;
      const qualifiesAtr =
        index >= changes.length - 4 &&
        localAtr > MIN_RANGE &&
        changes[index] >= localAtr * QUANT_JUMP_ATR_MULTIPLE &&
        changes[index] >= medianTickRange * 3.5;
      if (!qualifiesMedian && !qualifiesAtr) continue;
      jumpIndex = index;
      const from = prices[index];
      const to = prices[index + 1];
      jumpDirection = to > from ? 1 : to < from ? -1 : 0;
      jumpMagnitudeAtr = localAtr > MIN_RANGE ? changes[index] / localAtr : 0;
    }
  }

  const ticksSinceJump = jumpIndex >= 0 ? changes.length - jumpIndex - 1 : null;
  const priorChanges = changes.slice(0, Math.max(0, changes.length - 1));
  const atr15Prior = average(priorChanges.slice(-QUANT_ATR_FAST));
  const impulse = changes.length > 0 ? prices[prices.length - 1] - prices[prices.length - 2] : 0;
  const impulseVsAtr = atr15Prior > MIN_RANGE ? Math.abs(impulse) / atr15Prior : 0;
  const prior3Changes = changes.slice(0, Math.max(0, changes.length - 3));
  const atr15Before3 = average(prior3Changes.slice(-QUANT_ATR_FAST)) || atr15;
  const impulse3VsAtr = atr15Before3 > MIN_RANGE ? Math.abs(impulse3) / atr15Before3 : 0;
  const priorPrices = prices.slice(0, Math.max(0, prices.length - 10));
  const price30Ago = samples > QUANT_ER_WINDOW ? prices[samples - QUANT_ER_WINDOW - 1] : null;

  return {
    samples,
    ready: samples >= QUANT_HURST_WINDOW + 1,
    spot,
    atr15,
    atr100,
    atrRatio,
    efficiency30,
    hurst,
    medianTickRange,
    ticksSinceJump,
    jumpDirection,
    price30Ago,
    change30: price30Ago === null ? null : spot - price30Ago,
    impulse,
    atr15Prior,
    impulseVsAtr,
    priorAtrRatio: atrRatioAt(priorPrices),
    impulse3,
    impulse3VsAtr,
    efficiency3,
    jumpMagnitudeAtr,
  };
}

export interface QuantRegimeSignal {
  regime: QuantRegimeId;
  key: "vacuum" | "drift" | "post_jump" | "coil";
  label: string;
  contract: QuantContractKind;
  preferredContracts: QuantContractKind[];
  direction: -1 | 0 | 1;
  posterior: number;
  condition: string;
}

const REGIME_LABELS: Record<QuantRegimeId, string> = {
  1: "VOLATILITY VACUUM",
  2: "LOCKED DRIFT",
  3: "POST-JUMP CALM",
  4: "COIL BREAKOUT",
};

function regimePrior(regime: QuantRegimeId, family: QuantFamily | null): number {
  if (family === "jump") return regime === 3 ? 0.6 : regime === 4 ? 0.25 : 0.075;
  if (family === "drift") return regime === 2 ? 0.55 : regime === 1 ? 0.1 : regime === 4 ? 0.2 : 0.15;
  return regime === 1 ? 0.3 : regime === 2 ? 0.2 : regime === 4 ? 0.45 : 0.05;
}

function regimeScore(regime: QuantRegimeId, features: QuantFeatures): number {
  const ratio = features.atrRatio ?? 1;
  const efficiency = features.efficiency30 ?? 0;
  const hurst = features.hurst ?? 0.5;
  if (regime === 1) return clamp((0.78 - ratio) / 0.78, -1, 1) * 2 + clamp((0.48 - hurst) / 0.48, -1, 1) * 2;
  if (regime === 2) return clamp((efficiency - 0.62) / 0.38, -1, 1) * 2 + clamp((hurst - 0.55) / 0.45, -1, 1) * 2;
  if (regime === 3) {
    const ticks = features.ticksSinceJump;
    if (ticks === null) return -2;
    return 1 + clamp((2 - ticks) / 2, -1, 1) * 2;
  }
  const prior = features.priorAtrRatio ?? 1;
  const breakoutImpulse = Math.max(features.impulseVsAtr, features.impulse3VsAtr ?? 0);
  return clamp((breakoutImpulse - 1.55) / 2, -1, 1) * 2 + clamp((0.78 - prior) / 0.78, -1, 1) * 2;
}

/**
 * Rule-gated Bayesian four-regime router across 1HZ* and JD* indices.
 */
export function classifyQuantRegime(features: QuantFeatures, symbol: string): QuantRegimeSignal | null {
  if (!features.ready || features.hurst === null || features.atrRatio === null) return null;
  const family = quantFamily(symbol);
  const eligible: QuantRegimeId[] = [];

  // Regime 1: Volatility Compression / Quiet-Regime Harvest (compression <= 0.78 & mean-reverting/calm H)
  const quietCompression =
    family === "volatility" &&
    ((features.atrRatio <= 0.65 && features.hurst < 0.45) ||
      (features.atrRatio <= 0.78 && features.hurst <= 0.48 && (features.efficiency30 ?? 0) <= 0.42));
  if (quietCompression) eligible.push(1);

  // Regime 2: Locked Drift
  if (family !== "jump" && (features.efficiency30 ?? 0) >= 0.62 && features.hurst > 0.55) {
    eligible.push(2);
  }

  // Regime 3: Post-Jump Relaxation (JD10-JD100, ticksSinceJump <= 2)
  if (family === "jump" && features.ticksSinceJump !== null && features.ticksSinceJump <= 2) {
    eligible.push(3);
  }

  // Regime 4: Volatility Expansion / Coil Breakout (1-tick coil spike OR 3-tick impulse >= 1.55x ATR15 with ER3 >= 0.65)
  const singleCoilBreak =
    family === "volatility" &&
    features.priorAtrRatio !== null &&
    features.priorAtrRatio <= 0.7 &&
    features.impulseVsAtr > 2.2 &&
    features.impulse !== 0;
  const threeTickBreakout =
    features.impulse3 !== undefined &&
    features.impulse3 !== 0 &&
    (features.impulse3VsAtr ?? 0) >= 1.55 &&
    (features.efficiency3 ?? 0) >= 0.65;
  if (singleCoilBreak || (family === "volatility" && threeTickBreakout)) {
    eligible.push(4);
  }

  // Quiet JD inter-jump compression fallback when no jump occurred recently
  if (
    eligible.length === 0 &&
    family === "jump" &&
    features.atrRatio <= 0.75 &&
    (features.ticksSinceJump === null || features.ticksSinceJump >= 15)
  ) {
    eligible.push(1);
  }

  if (eligible.length === 0) return null;
  const priority: QuantRegimeId[] = [3, 4, 2, 1];
  const selected = priority.find((regime) => eligible.includes(regime))!;
  const weights = ([1, 2, 3, 4] as QuantRegimeId[]).map((regime) => {
    const prior = regimePrior(regime, family);
    const score = regimeScore(regime, features);
    const likelihood = Math.exp(clamp(score, -4, 4));
    return prior * likelihood * (eligible.includes(regime) ? 1 : 1e-9);
  });
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const posterior = total > 0 ? weights[selected - 1] / total : 0;

  if (selected === 1) {
    return {
      regime: 1,
      key: "vacuum",
      label: REGIME_LABELS[1],
      contract: "NOTOUCH",
      preferredContracts: ["NOTOUCH"],
      direction: 0,
      posterior: clamp(posterior, 0, 1),
      condition: "Compression ATR15/ATR100 <= 0.78 and calm Hurst; theta-harvest NOTOUCH / RANGE",
    };
  }
  if (selected === 2) {
    const direction: -1 | 1 = (features.change30 ?? 0) > 0 ? 1 : -1;
    return {
      regime: 2,
      key: "drift",
      label: REGIME_LABELS[2],
      contract: direction > 0 ? "CALL" : "PUT",
      preferredContracts: [direction > 0 ? "CALL" : "PUT"],
      direction,
      posterior: clamp(posterior, 0, 1),
      condition: "ER30 >= 0.62 and H > 0.55, routed with the P(t) vs P(t-30) direction",
    };
  }
  if (selected === 3) {
    const direction: -1 | 1 = features.jumpDirection === 1 ? -1 : 1;
    return {
      regime: 3,
      key: "post_jump",
      label: REGIME_LABELS[3],
      contract: "NOTOUCH",
      preferredContracts: ["NOTOUCH", direction > 0 ? "CALL" : "PUT"],
      direction,
      posterior: clamp(posterior, 0, 1),
      condition: "JD index with ticksSinceJump <= 2; harvest elevated post-jump IV via NOTOUCH",
    };
  }
  const impulseSource = Math.abs(features.impulse3 ?? 0) > Math.abs(features.impulse) ? (features.impulse3 ?? features.impulse) : features.impulse;
  const direction: -1 | 1 = impulseSource >= 0 ? 1 : -1;
  return {
    regime: 4,
    key: "coil",
    label: REGIME_LABELS[4],
    contract: "ONETOUCH",
    preferredContracts: ["ONETOUCH"],
    direction,
    posterior: clamp(posterior, 0, 1),
    condition: "3-tick impulse >= 1.55x ATR15 (ER3 >= 0.65) or coil breakout; ride short-horizon gamma",
  };
}

export interface QuantDuration {
  value: number;
  unit: QuantDurationUnit;
}

export interface QuantDurationWindow {
  unit: QuantDurationUnit;
  min: number;
  max: number;
  barrier: string | null;
  barrierOffset: number;
}

export interface QuantCapability {
  contract: QuantContractKind;
  duration: QuantDuration;
  maxDuration: QuantDuration;
  barrier: string | null;
  barrierOffset: number;
  pipSize: number;
  /** Full multi-unit duration windows parsed from contracts_for.available (ticks + seconds). */
  windows?: Partial<Record<QuantDurationUnit, QuantDurationWindow>>;
}

export type QuantCapabilities = Partial<Record<QuantContractKind, QuantCapability>>;

export function parseQuantDuration(value: string): QuantDuration | null {
  const match = /^(\d+(?:\.\d+)?)\s*([tsm])$/i.exec(value.trim());
  if (!match) return null;
  const amount = Number(match[1]);
  if (!finite(amount) || amount <= 0) return null;
  return { value: amount, unit: match[2].toLowerCase() as QuantDurationUnit };
}

export function durationUnitLabel(unit: QuantDurationUnit): string {
  if (unit === "t") return "ticks";
  if (unit === "s") return "seconds";
  return "minutes";
}

export function formatQuantDuration(duration: number, unit: QuantDurationUnit): string {
  return duration + unit;
}

function durationInUnit(duration: QuantDuration, unit: QuantDurationUnit): number | null {
  if (duration.unit === unit) return duration.value;
  if (duration.unit === "t" || unit === "t") return null;
  if (unit === "s") return duration.value * 60;
  return duration.value / 60;
}

interface QuantDurationCandidate {
  offer: ContractOffer;
  min: QuantDuration;
  max: QuantDuration;
  unit: QuantDurationUnit;
}

function durationCandidate(offer: ContractOffer): QuantDurationCandidate | null {
  const min = parseQuantDuration(offer.minContractDuration);
  const max = parseQuantDuration(offer.maxContractDuration);
  if (!min || !max) return null;
  const unit: QuantDurationUnit =
    min.unit === max.unit ? min.unit : min.unit === "t" || max.unit === "t" ? min.unit : "s";
  const minValue = durationInUnit(min, unit);
  const maxValue = durationInUnit(max, unit);
  if (minValue === null || maxValue === null || minValue <= 0 || maxValue <= 0 || minValue > maxValue) return null;
  return { offer, min: { value: minValue, unit }, max: { value: maxValue, unit }, unit };
}

function barrierOffsetOf(value: string | null): number {
  if (!value) return 0;
  const cleaned = value.trim().replace(/^[+-]+/, "");
  const parsed = Math.abs(Number.parseFloat(cleaned));
  return finite(parsed) ? parsed : 0;
}

function unitRank(unit: QuantDurationUnit): number {
  return unit === "t" ? 0 : unit === "s" ? 1 : 2;
}

/**
 * Extracts multi-unit term-structure windows (ticks 1t-20t and intraday seconds 15s-60s+)
 * across all 6 contract families: NOTOUCH, ONETOUCH, RANGE, UPORDOWN, CALL, PUT.
 */
export function extractQuantCapabilities(offers: readonly ContractOffer[]): QuantCapabilities {
  const kinds: QuantContractKind[] = ["NOTOUCH", "ONETOUCH", "RANGE", "UPORDOWN", "CALL", "PUT"];
  const result: QuantCapabilities = {};
  for (const kind of kinds) {
    const candidates = offers
      .filter((offer) => offer.contractType.toUpperCase() === kind)
      .map(durationCandidate)
      .filter((entry): entry is QuantDurationCandidate => entry !== null)
      .sort((left, right) => unitRank(left.unit) - unitRank(right.unit) || left.min.value - right.min.value);
    const selected = candidates[0];
    if (!selected) continue;

    const windows: Partial<Record<QuantDurationUnit, QuantDurationWindow>> = {};
    for (const entry of candidates) {
      const existing = windows[entry.unit];
      if (!existing) {
        windows[entry.unit] = {
          unit: entry.unit,
          min: entry.min.value,
          max: entry.max.value,
          barrier: entry.offer.barrier,
          barrierOffset: barrierOffsetOf(entry.offer.barrier),
        };
      } else {
        existing.min = Math.min(existing.min, entry.min.value);
        existing.max = Math.max(existing.max, entry.max.value);
      }
    }

    // Merge minute offers into seconds window too so 15s-60s solver knows 60s (1m) is valid
    if (windows.m && windows.s) {
      windows.s.max = Math.max(windows.s.max, windows.m.max * 60);
    }

    const maxValue = candidates
      .filter((entry) => entry.unit === selected.unit)
      .reduce((highest, entry) => Math.max(highest, entry.max.value), selected.max.value);
    const pipSize = selected.offer.pipSize > 0 ? selected.offer.pipSize : 0.01;
    result[kind] = {
      contract: kind,
      duration: { value: selected.min.value, unit: selected.min.unit },
      maxDuration: { value: maxValue, unit: selected.unit },
      barrier: selected.offer.barrier,
      barrierOffset: barrierOffsetOf(selected.offer.barrier),
      pipSize,
      windows,
    };
  }
  return result;
}

export function capabilitySupportsHorizon(
  capability: QuantCapability | undefined,
  duration: number,
  unit: QuantDurationUnit,
): boolean {
  if (!capability) return false;
  if (capability.windows) {
    const win = capability.windows[unit];
    if (win && duration >= win.min && duration <= win.max) return true;
    if (unit === "s" && duration % 60 === 0 && capability.windows.m) {
      const mins = duration / 60;
      if (mins >= capability.windows.m.min && mins <= capability.windows.m.max) return true;
    }
    return false;
  }
  return (
    capability.duration.unit === unit &&
    capability.maxDuration.unit === unit &&
    duration >= capability.duration.value &&
    duration <= capability.maxDuration.value
  );
}

/* ------------------------------------------------------------------ */
/* Barrier Hygiene (Single-Barrier & Dual-Barrier Corridor Contracts)  */
/* ------------------------------------------------------------------ */

function decimalsForPip(pip: number): number {
  if (!finite(pip) || pip <= 0) return 2;
  return clamp(Math.ceil(-Math.log10(pip)), 0, 8);
}

function roundBarrierOffset(offset: number, pip: number): number {
  const step = pip > 0 ? pip : 0.01;
  return Math.max(step, roundToStep(offset, step));
}

/**
 * Sanitizes single-barrier ONETOUCH / NOTOUCH offsets via Math.abs(parseFloat(String(raw)))
 * before prefixing + or - (never "-+0.42"), with optional 20*pipSize live safety floor.
 */
export function sanitizeSingleBarrier(
  rawOffset: unknown,
  pip: number,
  sign: "+" | "-",
  enforceTwentyPips = false,
): { barrier: string; offset: number } {
  const safePip = pip > 0 ? pip : 0.01;
  const cleaned = String(rawOffset ?? "").trim().replace(/^[+-]+/, "");
  const parsed = Math.abs(Number.parseFloat(cleaned));
  const minFloor = enforceTwentyPips ? safePip * 20 : safePip * 10;
  const safeVal = finite(parsed) && parsed > 0 ? Math.max(minFloor, parsed) : minFloor;
  const rounded = roundBarrierOffset(safeVal, safePip);
  return {
    barrier: sign + rounded.toFixed(decimalsForPip(safePip)),
    offset: rounded,
  };
}

/**
 * Sanitizes symmetric dual-barrier RANGE / UPORDOWN offsets (+offset / -offset, >= 20 * pipSize).
 */
export function sanitizeDualBarriers(
  rawOffset: unknown,
  pip: number,
): { barrier: string; barrier2: string; offset: number } {
  const safePip = pip > 0 ? pip : 0.01;
  const cleaned = String(rawOffset ?? "").trim().replace(/^[+-]+/, "");
  const parsed = Math.abs(Number.parseFloat(cleaned));
  const minFloor = safePip * 20;
  const safeVal = finite(parsed) && parsed > 0 ? Math.max(minFloor, parsed) : minFloor;
  const rounded = roundBarrierOffset(safeVal, safePip);
  const formatted = rounded.toFixed(decimalsForPip(safePip));
  return {
    barrier: "+" + formatted,
    barrier2: "-" + formatted,
    offset: rounded,
  };
}

function barrierFor(
  kind: QuantContractKind,
  capability: QuantCapability,
  direction: -1 | 0 | 1,
  atr15: number,
  enforceTwentyPips = false,
  horizonTicksCount = 10,
  ticksSinceJump: number | null = null,
): { barrier: string | null; barrier2: string | null; offset: number } {
  if (kind === "CALL" || kind === "PUT") return { barrier: null, barrier2: null, offset: 0 };
  const pip = capability.pipSize > 0 ? capability.pipSize : 0.01;
  const horizonScale = Math.sqrt(clamp(horizonTicksCount / 10, 0.55, 2.2));
  const jumpRelaxWidener =
    ticksSinceJump !== null && ticksSinceJump <= 2 ? 1.25 + (2 - ticksSinceJump) * 0.12 : 1.0;

  if (kind === "RANGE" || kind === "UPORDOWN") {
    const mult = kind === "RANGE" ? 2.15 * horizonScale * jumpRelaxWidener : 1.55 * horizonScale;
    const dual = sanitizeDualBarriers(Math.max(pip * 20, atr15 * mult), pip);
    return { barrier: dual.barrier, barrier2: dual.barrier2, offset: dual.offset };
  }

  const minFloor = enforceTwentyPips ? pip * 20 : pip * 10;
  const fallback = Math.max(
    minFloor,
    atr15 * (kind === "NOTOUCH" ? 1.0 * horizonScale * jumpRelaxWidener : 0.85 * Math.sqrt(clamp(horizonTicksCount / 5, 0.8, 1.6))),
  );
  const offered = capability.barrierOffset;
  const saneCeiling = Math.max(pip * 100, atr15 * 20);
  const chosen = !enforceTwentyPips && offered > 0 && offered <= saneCeiling ? offered : Math.max(minFloor, offered > 0 && offered <= saneCeiling ? offered : fallback);

  if (kind === "ONETOUCH") {
    const single = sanitizeSingleBarrier(chosen, pip, direction < 0 ? "-" : "+", enforceTwentyPips);
    return { barrier: single.barrier, barrier2: null, offset: single.offset };
  }
  const raw = capability.barrier?.trim() ?? "";
  const sign: "+" | "-" = direction > 0 ? "-" : direction < 0 ? "+" : raw.startsWith("-") ? "-" : "+";
  const single = sanitizeSingleBarrier(chosen, pip, raw ? (raw.startsWith("-") ? "-" : "+") : sign, enforceTwentyPips);
  return { barrier: single.barrier, barrier2: null, offset: single.offset };
}

/* ------------------------------------------------------------------ */
/* Analytical First-Passage, Corridor Series, IV Inversion & Greeks    */
/* ------------------------------------------------------------------ */

export function normalCdf(value: number): number {
  if (!Number.isFinite(value)) return value > 0 ? 1 : 0;
  const sign = value < 0 ? -1 : 1;
  const x = Math.abs(value) / Math.sqrt(2);
  const t = 1 / (1 + 0.3275911 * x);
  const coefficients = [0.254829592, -0.284496736, 1.421413741, -1.453152027, 0.284496736];
  const erfApprox =
    1 -
    ((((coefficients[4] * t + coefficients[3]) * t + coefficients[2]) * t + coefficients[1]) * t + coefficients[0]) *
      t *
      Math.exp(-x * x);
  return clamp(0.5 * (1 + sign * erfApprox), 0, 1);
}

/**
 * Symmetric corridor survival probability P(max_{0<=t<=T} |S_t - S_0| < offset)
 * via 5-term alternating method-of-images series.
 */
export function corridorStayProbability(sigma: number, horizon: number, offset: number): number {
  if (!finite(sigma) || sigma <= MIN_RANGE) return offset > 0 ? 1 : 0;
  if (offset <= 0) return 0;
  const denom = sigma * Math.sqrt(Math.max(0.25, horizon));
  if (offset / denom > 7.5) return 0.999999;
  if (offset / denom < 0.22) return 0.0001;
  let sum = 0;
  for (let k = -3; k <= 3; k += 1) {
    const sign = k % 2 === 0 ? 1 : -1;
    const hi = ((2 * k + 1) * offset) / denom;
    const lo = ((2 * k - 1) * offset) / denom;
    sum += sign * (normalCdf(hi) - normalCdf(lo));
  }
  return clamp(sum, 0, 1);
}

/**
 * Asymmetric corridor survival when spot S has drifted from entry S_0 inside [L, U].
 */
export function asymmetricCorridorWinProb(
  kind: QuantContractKind,
  spot: number,
  entrySpot: number,
  barrierOffset: number,
  direction: -1 | 0 | 1,
  sigma: number,
  remainingHorizon: number,
): number {
  const safeTau = Math.max(0.25, remainingHorizon);
  const safeSigma = Math.max(1e-8, sigma);
  const sqrtTau = Math.sqrt(safeTau);

  if (kind === "CALL" || kind === "PUT") {
    const dist = kind === "CALL" ? spot - entrySpot : entrySpot - spot;
    return clamp(normalCdf(dist / (safeSigma * sqrtTau)), 0.01, 0.99);
  }

  if (kind === "RANGE" || kind === "UPORDOWN") {
    const upper = entrySpot + barrierOffset;
    const lower = entrySpot - barrierOffset;
    if (spot >= upper || spot <= lower) return kind === "RANGE" ? 0 : 1;
    const distUp = upper - spot;
    const distDown = spot - lower;
    const touchUp = 2 * normalCdf(-distUp / (safeSigma * sqrtTau));
    const touchDown = 2 * normalCdf(-distDown / (safeSigma * sqrtTau));
    const stay = clamp(1 - touchUp - touchDown + touchUp * touchDown * 0.5, 0.001, 0.999);
    return kind === "RANGE" ? stay : 1 - stay;
  }

  const sign = direction < 0 ? -1 : 1;
  const barrierLevel = entrySpot + sign * barrierOffset;
  const distToBarrier = sign > 0 ? barrierLevel - spot : spot - barrierLevel;
  if (distToBarrier <= 0) return kind === "ONETOUCH" ? 1 : 0;
  const pTouch = clamp(2 * normalCdf(-distToBarrier / (safeSigma * sqrtTau)), 0.001, 0.999);
  return kind === "NOTOUCH" ? 1 - pTouch : pTouch;
}

/**
 * Numerically inverts Deriv's live proposal quote (ask / payout) into exact implied
 * per-tick volatility sigma_implied via bisection over the Brownian reflection / corridor model.
 */
export function invertImpliedVolatility(
  kind: QuantContractKind,
  pImpliedWin: number,
  horizonTicksCount: number,
  barrierOffset: number,
  sigmaAnchor: number,
): number | null {
  if (kind === "CALL" || kind === "PUT" || barrierOffset <= 0 || horizonTicksCount <= 0) return null;
  const targetP = clamp(pImpliedWin, 0.015, 0.985);
  const sqrtT = Math.sqrt(Math.max(1, horizonTicksCount));

  // Monotone target in sigma: pTouch(sigma) or pOutside(sigma) increases strictly with sigma
  const targetExcursion = kind === "NOTOUCH" || kind === "RANGE" ? 1 - targetP : targetP;
  const excursionAt = (sigma: number): number => {
    if (kind === "RANGE" || kind === "UPORDOWN") {
      return 1 - corridorStayProbability(sigma, horizonTicksCount, barrierOffset);
    }
    return clamp(2 * normalCdf(-barrierOffset / (sigma * sqrtT)), 0, 1);
  };

  const ref = sigmaAnchor > MIN_RANGE ? sigmaAnchor : barrierOffset / sqrtT;
  let lo = Math.max(1e-9, ref * 0.02);
  let hi = Math.max(lo * 10, ref * 25, (barrierOffset / sqrtT) * 20);
  for (let i = 0; i < 36; i += 1) {
    const mid = 0.5 * (lo + hi);
    if (excursionAt(mid) < targetExcursion) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

export interface QuantGreeks {
  delta: number;
  gamma: number;
  thetaPerTick: number;
  vega: number;
  barrierSigmaDist: number;
  sigmaRealized: number;
  sigmaImplied: number | null;
}

/**
 * Computes discrete-time option sensitivities (Delta, Gamma, Theta/tick, Vega, and
 * standardized barrier distance |b| / (sigma * sqrt(T))) for the active or previewed contract.
 */
export function computeQuantGreeks(input: {
  kind: QuantContractKind;
  spot: number;
  entrySpot: number;
  barrierOffset: number;
  direction: -1 | 0 | 1;
  sigmaRealized: number;
  sigmaImplied: number | null;
  remainingTicks: number;
  payout: number;
  pipSize: number;
}): QuantGreeks {
  const sigma = Math.max(input.pipSize * 0.5, input.sigmaRealized);
  const tau = Math.max(1, input.remainingTicks);
  const payout = Math.max(0.35, input.payout);
  const dS = Math.max(input.pipSize, sigma * 0.2);
  const dSigma = Math.max(1e-7, sigma * 0.05);

  const val = (s: number, sig: number, t: number): number =>
    payout *
    asymmetricCorridorWinProb(
      input.kind,
      s,
      input.entrySpot,
      input.barrierOffset,
      input.direction,
      sig,
      t,
    );

  const v0 = val(input.spot, sigma, tau);
  const vUp = val(input.spot + dS, sigma, tau);
  const vDn = val(input.spot - dS, sigma, tau);
  // Normalize Delta & Gamma per 1-sigma spot move so telemetry is scale-invariant across 1HZ10V..1HZ100V
  const rawDelta = (vUp - vDn) / (2 * dS);
  const rawGamma = (vUp - 2 * v0 + vDn) / (dS * dS);
  const deltaPerSigma = rawDelta * sigma;
  const gammaPerSigma = rawGamma * sigma * sigma;

  const vNextTick = val(input.spot, sigma, Math.max(0.25, tau - 1));
  const thetaPerTick = vNextTick - v0;

  const vVolUp = val(input.spot, sigma + dSigma, tau);
  const vVolDn = val(input.spot, Math.max(1e-8, sigma - dSigma), tau);
  // Vega per +1% relative volatility shift
  const vega = (vVolUp - vVolDn) / 10;

  let nearestDist = input.barrierOffset;
  if (input.kind === "RANGE" || input.kind === "UPORDOWN") {
    const dTop = Math.max(0, input.entrySpot + input.barrierOffset - input.spot);
    const dBot = Math.max(0, input.spot - (input.entrySpot - input.barrierOffset));
    nearestDist = Math.min(dTop, dBot);
  } else if (input.kind === "NOTOUCH" || input.kind === "ONETOUCH") {
    const sign = input.direction < 0 ? -1 : 1;
    const bLevel = input.entrySpot + sign * input.barrierOffset;
    nearestDist = Math.abs(bLevel - input.spot);
  }
  const barrierSigmaDist =
    input.barrierOffset > 0 ? nearestDist / (sigma * Math.sqrt(tau)) : Math.abs(input.spot - input.entrySpot) / (sigma * Math.sqrt(tau));

  return {
    delta: Number(deltaPerSigma.toFixed(4)),
    gamma: Number(gammaPerSigma.toFixed(4)),
    thetaPerTick: Number(thetaPerTick.toFixed(4)),
    vega: Number(vega.toFixed(4)),
    barrierSigmaDist: Number(barrierSigmaDist.toFixed(2)),
    sigmaRealized: sigma,
    sigmaImplied: input.sigmaImplied,
  };
}

/* ------------------------------------------------------------------ */
/* Legacy Single-Plan Builder + Multi-Horizon Term-Structure Solver    */
/* ------------------------------------------------------------------ */

export interface QuantTradePlan {
  key: string;
  symbol: string;
  family: QuantFamily;
  regime: QuantRegimeId;
  regimeLabel: string;
  condition: string;
  contract: QuantContractKind;
  direction: -1 | 0 | 1;
  duration: number;
  unit: QuantDurationUnit;
  barrier: string | null;
  barrier2?: string | null;
  barrierOffset: number;
  pipSize: number;
  pRealized: number;
  posterior: number;
  sigmaRealized?: number;
  sigmaPrior?: number;
  expectedHoldSec?: number;
}

export interface QuantPlanInput {
  symbol: string;
  features: QuantFeatures;
  signal: QuantRegimeSignal;
  capabilities: QuantCapabilities;
  history: readonly Tick[];
  horizonMode?: QuantHorizonMode;
}

function horizonTicks(duration: number, unit: QuantDurationUnit): number {
  if (unit === "t") return Math.max(1, Math.round(duration));
  if (unit === "m") return Math.max(1, Math.round(duration * 60));
  return Math.max(1, Math.round(duration));
}

export function expectedHoldingSeconds(
  kind: QuantContractKind,
  duration: number,
  unit: QuantDurationUnit,
  earlyExitEnabled = true,
): number {
  const totalSec = horizonTicks(duration, unit);
  if (!earlyExitEnabled) return totalSec;
  if (kind === "NOTOUCH" || kind === "RANGE") {
    // 10t-30s horizons allow ~38% of theta-harvest positions to hit 62% capture around 0.54*T
    const earlyProb = totalSec >= 10 ? 0.38 : totalSec >= 8 ? 0.22 : 0.05;
    return Math.max(2, earlyProb * (0.54 * totalSec) + (1 - earlyProb) * (0.9 * totalSec));
  }
  if (kind === "ONETOUCH" || kind === "UPORDOWN") {
    // First-passage contracts settle immediately on touch (~0.58*T average on hits)
    return Math.max(2, 0.68 * totalSec);
  }
  return totalSec;
}

function chooseRoute(
  signal: QuantRegimeSignal,
  capabilities: QuantCapabilities,
): { contract: QuantContractKind; capability: QuantCapability; duration: number; unit: QuantDurationUnit } | null {
  for (const contract of signal.preferredContracts) {
    const capability = capabilities[contract];
    if (!capability) continue;
    if (contract === "NOTOUCH" && (signal.regime === 1 || signal.regime === 3)) {
      if (capability.duration.unit !== "t") continue;
      if (capability.maxDuration.unit !== "t" || capability.maxDuration.value < 10) continue;
      return { contract, capability, duration: 10, unit: "t" };
    }
    if (signal.regime === 2 || contract === "ONETOUCH") {
      if (capability.duration.unit !== "t") continue;
      if (capability.duration.value > 5 || capability.maxDuration.value < 5 || capability.maxDuration.unit !== "t") continue;
      return { contract, capability, duration: 5, unit: "t" };
    }
    return { contract, capability, duration: capability.duration.value, unit: capability.duration.unit };
  }
  return null;
}

/**
 * Preserved deterministic trade-plan builder (used by baseline unit tests and as fallback).
 */
export function buildQuantTradePlan(input: QuantPlanInput): QuantTradePlan | null {
  const family = quantFamily(input.symbol);
  if (!family || !input.features.ready || input.features.hurst === null) return null;
  const route = chooseRoute(input.signal, input.capabilities);
  if (!route) return null;
  const barrier = barrierFor(route.contract, route.capability, input.signal.direction, input.features.atr15, false);
  const prices = cleanHistory(input.history).map((t) => t.quote);
  const vol = bayesianShrunkVolatility(prices, input.symbol);
  const pRealized = estimateQuantRealizedProbability({
    kind: route.contract,
    regime: input.signal.regime,
    direction: input.signal.direction,
    history: input.history,
    duration: route.duration,
    unit: route.unit,
    barrierOffset: barrier.offset,
    features: input.features,
    symbol: input.symbol,
  });
  const key = [
    input.symbol,
    route.contract,
    input.signal.direction,
    route.duration + route.unit,
    barrier.barrier ?? "none",
    barrier.barrier2 ?? "none",
  ].join("|");
  return {
    key,
    symbol: input.symbol,
    family,
    regime: input.signal.regime,
    regimeLabel: input.signal.label,
    condition: input.signal.condition,
    contract: route.contract,
    direction: input.signal.direction,
    duration: route.duration,
    unit: route.unit,
    barrier: barrier.barrier,
    barrier2: barrier.barrier2,
    barrierOffset: barrier.offset,
    pipSize: route.capability.pipSize > 0 ? route.capability.pipSize : 0.01,
    pRealized,
    posterior: input.signal.posterior,
    sigmaRealized: vol.sigmaRealized,
    sigmaPrior: vol.sigmaPrior,
    expectedHoldSec: expectedHoldingSeconds(route.contract, route.duration, route.unit, true),
  };
}

/**
 * Multi-Horizon Term-Structure & Payoff Surface Candidate Generator (5t-20t & 15s-60s):
 * Generates ranked candidate plans across NOTOUCH, RANGE, ONETOUCH, UPORDOWN, CALL, PUT
 * obeying contracts_for duration bounds and 20-pip barrier hygiene.
 */
export function buildMultiHorizonCandidates(input: QuantPlanInput): QuantTradePlan[] {
  const family = quantFamily(input.symbol);
  if (!family || !input.features.ready || input.features.hurst === null) return [];
  const mode = input.horizonMode ?? "auto";
  const prices = cleanHistory(input.history).map((t) => t.quote);
  const vol = bayesianShrunkVolatility(prices, input.symbol);

  const desiredHorizons: QuantDuration[] = [];
  if (mode !== "auto") {
    const parsed = parseQuantDuration(mode);
    if (parsed) desiredHorizons.push(parsed);
  } else if (input.signal.regime === 1) {
    // Volatility Compression: favor 12t, 15t, 10t, 15s, 30s for smooth theta harvest & early-sell window
    desiredHorizons.push(
      { value: 12, unit: "t" },
      { value: 15, unit: "t" },
      { value: 10, unit: "t" },
      { value: 15, unit: "s" },
      { value: 30, unit: "s" },
      { value: 20, unit: "t" },
    );
  } else if (input.signal.regime === 3) {
    // Post-Jump Relaxation (JD*): decay optimal horizon with ticksSinceJump
    const k = input.features.ticksSinceJump ?? 1;
    if (k <= 1) {
      desiredHorizons.push(
        { value: 12, unit: "t" },
        { value: 15, unit: "t" },
        { value: 10, unit: "t" },
        { value: 15, unit: "s" },
        { value: 8, unit: "t" },
      );
    } else {
      desiredHorizons.push(
        { value: 10, unit: "t" },
        { value: 8, unit: "t" },
        { value: 12, unit: "t" },
        { value: 15, unit: "s" },
      );
    }
  } else if (input.signal.regime === 4) {
    // Volatility Expansion Breakout: short 5t-8t horizons maximize gamma convexity
    desiredHorizons.push(
      { value: 5, unit: "t" },
      { value: 8, unit: "t" },
      { value: 10, unit: "t" },
      { value: 15, unit: "s" },
    );
  } else {
    // Locked Drift
    desiredHorizons.push(
      { value: 5, unit: "t" },
      { value: 8, unit: "t" },
      { value: 10, unit: "t" },
      { value: 15, unit: "s" },
    );
  }

  let candidateContracts: QuantContractKind[];
  if (input.signal.regime === 1) {
    candidateContracts = ["NOTOUCH", "RANGE"];
  } else if (input.signal.regime === 3) {
    const fade: QuantContractKind = input.signal.direction > 0 ? "CALL" : "PUT";
    candidateContracts = ["NOTOUCH", "RANGE", fade];
  } else if (input.signal.regime === 4) {
    candidateContracts = ["ONETOUCH", "UPORDOWN"];
  } else {
    const dirCallPut: QuantContractKind = input.signal.direction > 0 ? "CALL" : "PUT";
    candidateContracts = [dirCallPut, "ONETOUCH"];
  }

  const plans: QuantTradePlan[] = [];
  for (const contract of candidateContracts) {
    const cap = input.capabilities[contract];
    if (!cap) continue;
    for (const h of desiredHorizons) {
      if (!capabilitySupportsHorizon(cap, h.value, h.unit)) continue;
      const effTicks = horizonTicks(h.value, h.unit);
      const b = barrierFor(
        contract,
        cap,
        input.signal.direction,
        input.features.atr15,
        true,
        effTicks,
        input.features.ticksSinceJump,
      );
      const pRealized = estimateQuantRealizedProbability({
        kind: contract,
        regime: input.signal.regime,
        direction: input.signal.direction,
        history: input.history,
        duration: h.value,
        unit: h.unit,
        barrierOffset: b.offset,
        features: input.features,
        symbol: input.symbol,
      });
      const holdSec = expectedHoldingSeconds(contract, h.value, h.unit, true);
      const key = [
        input.symbol,
        contract,
        input.signal.direction,
        h.value + h.unit,
        b.barrier ?? "none",
        b.barrier2 ?? "none",
      ].join("|");
      plans.push({
        key,
        symbol: input.symbol,
        family,
        regime: input.signal.regime,
        regimeLabel: input.signal.label,
        condition: input.signal.condition,
        contract,
        direction: input.signal.direction,
        duration: h.value,
        unit: h.unit,
        barrier: b.barrier,
        barrier2: b.barrier2,
        barrierOffset: b.offset,
        pipSize: cap.pipSize > 0 ? cap.pipSize : 0.01,
        pRealized,
        posterior: input.signal.posterior,
        sigmaRealized: vol.sigmaRealized,
        sigmaPrior: vol.sigmaPrior,
        expectedHoldSec: holdSec,
      });
      // Keep top 2 distinct horizons per contract family so proposal budget stays light
      if (plans.filter((p) => p.contract === contract).length >= 2) break;
    }
  }
  return plans.slice(0, 3);
}

function cleanHistory(history: readonly Tick[]): Tick[] {
  return history.filter((tick) => finite(tick.quote) && tick.quote > 0).slice(-QUANT_BUFFER_SIZE);
}

export interface RealizedProbabilityInput {
  kind: QuantContractKind;
  regime: QuantRegimeId;
  direction: -1 | 0 | 1;
  history: readonly Tick[];
  duration: number;
  unit: QuantDurationUnit;
  barrierOffset: number;
  features: QuantFeatures;
  symbol?: string;
}

function notouchSurvival(history: readonly Tick[], horizon: number, offset: number): number | null {
  if (history.length < horizon + 8 || offset <= 0) return null;
  const lastStart = history.length - horizon - 1;
  const firstStart = Math.max(1, history.length - 100 - horizon);
  let wins = 0;
  let windows = 0;
  for (let start = firstStart; start <= lastStart && windows < 100; start += 1) {
    const entry = history[start].quote;
    const upper = entry + offset;
    const lower = entry - offset;
    let touched = false;
    for (let index = start + 1; index <= start + horizon; index += 1) {
      const quote = history[index].quote;
      if (quote >= upper || quote <= lower) {
        touched = true;
        break;
      }
    }
    windows += 1;
    if (!touched) wins += 1;
  }
  return windows >= 8 ? wins / windows : null;
}

function directionalFrequency(history: readonly Tick[], horizon: number, direction: -1 | 0 | 1): number | null {
  if (history.length < horizon + 8 || direction === 0) return null;
  const first = Math.max(0, history.length - 120);
  const last = history.length - horizon - 1;
  let matches = 0;
  let samples = 0;
  for (let index = first; index <= last; index += 1) {
    const delta = history[index + horizon].quote - history[index].quote;
    if (delta === 0) continue;
    samples += 1;
    if ((direction > 0 && delta > 0) || (direction < 0 && delta < 0)) matches += 1;
  }
  return samples >= 8 ? matches / samples : null;
}

export function betaBinomialShrunk(successes: number, windows: number, prior = 0.5): number {
  const safeSuccesses = Math.max(0, successes);
  const safeWindows = Math.max(0, windows);
  return (safeSuccesses + QUANT_PRIOR_WEIGHT * prior) / (safeWindows + QUANT_PRIOR_WEIGHT);
}

export function analyticalBarrierProbability(
  history: readonly Tick[],
  kind: "NOTOUCH" | "ONETOUCH" | "RANGE" | "UPORDOWN",
  horizon: number,
  offset: number,
  symbol?: string,
): number {
  const prices = cleanHistory(history).map((tick) => tick.quote);
  if (prices.length < 2 || offset <= 0) {
    return kind === "NOTOUCH" || kind === "RANGE" ? 0.6 : 0.55;
  }
  const { sigmaRealized } = bayesianShrunkVolatility(prices, symbol, QUANT_PRIOR_WEIGHT);
  if (!finite(sigmaRealized) || sigmaRealized <= MIN_RANGE) {
    return kind === "NOTOUCH" || kind === "RANGE" ? 0.6 : 0.55;
  }
  if (kind === "RANGE" || kind === "UPORDOWN") {
    const stay = corridorStayProbability(sigmaRealized, Math.max(1, horizon), offset);
    return kind === "RANGE" ? stay : 1 - stay;
  }
  const pTouch = clamp(2 * normalCdf(-offset / (sigmaRealized * Math.sqrt(Math.max(1, horizon)))), 0, 1);
  return kind === "NOTOUCH" ? 1 - pTouch : pTouch;
}

function onetouchFrequency(history: readonly Tick[], horizon: number, direction: -1 | 0 | 1, offset: number): number | null {
  if (history.length < horizon + 8 || offset <= 0 || direction === 0) return null;
  const lastStart = history.length - horizon - 1;
  const firstStart = Math.max(0, history.length - 100 - horizon);
  let hits = 0;
  let windows = 0;
  for (let start = firstStart; start <= lastStart && windows < 100; start += 1) {
    const entry = history[start].quote;
    const target = direction > 0 ? entry + offset : entry - offset;
    let touched = false;
    for (let index = start + 1; index <= start + horizon; index += 1) {
      const quote = history[index].quote;
      if (direction > 0 ? quote >= target : quote <= target) {
        touched = true;
        break;
      }
    }
    windows += 1;
    if (touched) hits += 1;
  }
  return windows >= 8 ? hits / windows : null;
}

export function estimateQuantRealizedProbability(input: RealizedProbabilityInput): number {
  const history = cleanHistory(input.history);
  const horizon = Math.min(60, Math.max(1, horizonTicks(input.duration, input.unit)));

  if (input.kind === "NOTOUCH" || input.kind === "RANGE") {
    const raw = notouchSurvival(history, horizon, input.barrierOffset);
    const analytical = analyticalBarrierProbability(history, input.kind, horizon, input.barrierOffset, input.symbol);
    if (raw !== null) {
      const empiricalSurvival = betaBinomialShrunk(Math.round(raw * 100), 100, analytical);
      const blended = 0.7 * analytical + 0.3 * empiricalSurvival;
      return clamp(blended, 0.5, 0.92);
    }
    return clamp(0.7 * analytical + 0.3 * betaBinomialShrunk(0, 0, analytical), 0.5, 0.92);
  }

  if (input.kind === "ONETOUCH" || input.kind === "UPORDOWN") {
    const raw =
      input.kind === "UPORDOWN"
        ? (() => {
            const stay = notouchSurvival(history, horizon, input.barrierOffset);
            return stay === null ? null : 1 - stay;
          })()
        : onetouchFrequency(history, horizon, input.direction, input.barrierOffset);
    const analytical = analyticalBarrierProbability(history, input.kind, horizon, input.barrierOffset, input.symbol);
    if (raw !== null) {
      const empiricalHits = betaBinomialShrunk(Math.round(raw * 100), 100, analytical);
      const blended = 0.7 * analytical + 0.3 * empiricalHits;
      return clamp(blended, 0.35, 0.88);
    }
    return clamp(0.7 * analytical + 0.3 * betaBinomialShrunk(0, 0, analytical), 0.35, 0.88);
  }

  const raw = directionalFrequency(history, Math.max(2, horizon), input.direction);
  if (raw !== null) {
    const shrunk = betaBinomialShrunk(Math.round(raw * 120), 120, 0.5);
    if (input.regime === 2) return clamp(shrunk, 0.45, 0.72);
    if (input.regime === 3) return clamp(shrunk, 0.5, 0.78);
    return clamp(shrunk, 0.45, 0.72);
  }
  return clamp(0.55, 0.45, 0.72);
}

export interface QuantQuoteMetrics {
  ask: number;
  payout: number;
  pImplied: number;
  evPct: number;
  evPerSec?: number;
  sigmaImplied?: number | null;
}

export function quantQuoteMetrics(
  quote: Pick<Quote, "ask" | "payout">,
  pRealized: number,
  plan?: Pick<QuantTradePlan, "contract" | "duration" | "unit" | "barrierOffset" | "sigmaRealized" | "expectedHoldSec">,
): QuantQuoteMetrics {
  const ask = quote.ask > 0 ? quote.ask : 0;
  const payout = quote.payout > 0 ? quote.payout : 0;
  const pImplied = ask > 0 && payout > 0 ? clamp(ask / payout, 0, 1) : 0;
  const evPct = ask > 0 ? ((clamp(pRealized, 0, 1) * payout - ask) / ask) * 100 : 0;
  if (!plan) return { ask, payout, pImplied, evPct };

  const effTicks = horizonTicks(plan.duration, plan.unit);
  const sigmaImplied = invertImpliedVolatility(
    plan.contract,
    pImplied,
    effTicks,
    plan.barrierOffset,
    plan.sigmaRealized ?? 0,
  );
  const holdSec = Math.max(1, plan.expectedHoldSec ?? expectedHoldingSeconds(plan.contract, plan.duration, plan.unit, true));
  const evPerSec = evPct / holdSec;
  return { ask, payout, pImplied, evPct, evPerSec, sigmaImplied };
}

export function quantKellyFraction(pRealized: number, payout: number, ask: number): number {
  if (payout <= ask || ask <= 0) return 0;
  const netOdds = (payout - ask) / ask;
  if (netOdds <= MIN_RANGE) return 0;
  const fraction = (netOdds * clamp(pRealized, 0, 1) - (1 - clamp(pRealized, 0, 1))) / netOdds;
  return clamp(fraction, 0, 1);
}

export function quantStakeCap(balance: number): number {
  if (!Number.isFinite(balance) || balance <= 0) return QUANT_MIN_STAKE;
  const percentage = balance * QUANT_BALANCE_STAKE_PCT;
  return Math.max(QUANT_MIN_STAKE, Math.min(QUANT_MAX_STAKE, percentage));
}

export interface QuantSizingInput {
  mode: "kelly" | "fixed";
  balance: number;
  quote: Pick<Quote, "ask" | "payout">;
  pRealized: number;
  fixedStake: number;
  sessionPnl?: number;
}

export function sizeQuantStake(input: QuantSizingInput): number {
  // $13.00 Principal Shield: whenever sessionPnl is explicitly provided and < +$0.50,
  // strictly enforce the $0.35 floor so core capital never faces oversized variance.
  if (input.sessionPnl !== undefined && input.sessionPnl < QUANT_KELLY_UNLOCK_PNL) {
    return QUANT_MIN_STAKE;
  }
  const baseCap = quantStakeCap(input.balance);
  const profitHeadroom =
    input.sessionPnl !== undefined && input.sessionPnl >= QUANT_KELLY_UNLOCK_PNL
      ? Math.min(QUANT_MAX_STAKE, QUANT_MIN_STAKE + input.sessionPnl * 0.5)
      : baseCap;
  const cap = Math.max(baseCap, profitHeadroom);
  const roundBelowCap = (value: number): number => {
    const capStep = Math.max(QUANT_MIN_STAKE, Math.floor((cap + 1e-9) / QUANT_STAKE_STEP) * QUANT_STAKE_STEP);
    return Number(Math.min(capStep, roundStake(clamp(value, QUANT_MIN_STAKE, cap))).toFixed(2));
  };
  if (input.mode === "fixed") return roundBelowCap(input.fixedStake);
  const fraction = quantKellyFraction(input.pRealized, input.quote.payout, input.quote.ask);
  const effectiveWealth =
    input.sessionPnl !== undefined && input.sessionPnl >= QUANT_KELLY_UNLOCK_PNL
      ? Math.max(input.balance, 20 + input.sessionPnl * 10)
      : Math.max(0, input.balance);
  const raw = effectiveWealth * 0.25 * Math.max(0, fraction);
  return roundBelowCap(raw);
}

export function quantAutoStopLoss(): number {
  return Number(roundToStep(QUANT_MIN_STAKE * 6, QUANT_STAKE_STEP).toFixed(2));
}

export function quantAutoTakeProfit(): number {
  return QUANT_AUTO_TAKE_PROFIT;
}

export interface HarvestDecisionInput {
  enabled: boolean;
  targetCapturePct: number;
  buyPrice: number;
  payout: number;
  bidPrice: number;
  isValidToSell: boolean;
  isSold: boolean;
  contract?: QuantContractKind;
  peakBidProfit?: number;
  remainingTicks?: number;
  remainingSeconds?: number;
}

/**
 * Asymmetric Early-Exit Engine & Mandatory Final-Tick Race Guard:
 * - Never sends sell when remainingTicks <= 1 or remainingSeconds <= 2 or isSold === true.
 * - NOTOUCH / RANGE: harvests when net bid profit >= targetCapturePct (60%-65%) of maxNetProfit.
 * - ONETOUCH / UPORDOWN: activates Trailing Peak-Floor Lock once bid profit exceeds +35% of maxNetProfit,
 *   allowing explosive runners to hit 100% barrier touch while locking 78% of peak profit on pullbacks.
 */
export function shouldHarvest(input: HarvestDecisionInput): boolean {
  const remainingTicks = input.remainingTicks ?? Number.POSITIVE_INFINITY;
  const remainingSeconds = input.remainingSeconds ?? Number.POSITIVE_INFINITY;
  if (
    !input.enabled ||
    input.isSold ||
    remainingTicks <= 1 ||
    remainingSeconds <= 2 ||
    !input.isValidToSell ||
    input.buyPrice <= 0 ||
    input.payout <= 0
  ) {
    return false;
  }
  const maxNetProfit = input.payout - input.buyPrice;
  if (maxNetProfit <= 0) return false;
  const unrealized = input.bidPrice - input.buyPrice;
  if (unrealized < 0.04) return false;

  if (input.contract === "ONETOUCH" || input.contract === "UPORDOWN") {
    const peakProfit = Math.max(input.peakBidProfit ?? 0, unrealized);
    if (peakProfit < maxNetProfit * QUANT_TRAILING_ARM_PCT) return false;
    // Near-max lock (>= 88% of max payout): harvest immediately before spread flickers
    if (unrealized >= maxNetProfit * 0.88) return true;
    // Trailing pullback lock: let climbing runners run to 100%, sell only on pullback to <= 78% of peak
    return peakProfit >= 0.05 && unrealized <= peakProfit * QUANT_TRAILING_LOCK_RATIO;
  }

  const target = (maxNetProfit * clamp(input.targetCapturePct, QUANT_CAPTURE_FLOOR, QUANT_CAPTURE_CEILING)) / 100;
  return unrealized >= target;
}

export interface QuantSettledObservation {
  won: boolean;
  pImplied: number;
}

export interface EdgeDriftResult {
  triggered: boolean;
  winRate: number;
  breakeven: number;
  trades: number;
}

export function edgeDriftBreaker(observations: readonly QuantSettledObservation[]): EdgeDriftResult {
  const window = observations.slice(-QUANT_BREAKER_WINDOW).filter((row) => finite(row.pImplied) && row.pImplied > 0);
  if (window.length < QUANT_BREAKER_MIN_TRADES) {
    return { triggered: false, winRate: 0, breakeven: 0, trades: window.length };
  }
  const wins = window.filter((row) => row.won).length;
  const winRate = wins / window.length;
  const breakeven = clamp(average(window.map((row) => row.pImplied)), 0, 1);
  return { triggered: winRate < breakeven - QUANT_BREAKER_DROP, winRate, breakeven, trades: window.length };
}
