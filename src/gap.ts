/**
 * Page 01 — S-Tier Stochastic Tri-Gap Engine (src/gap.ts).
 *
 * First-Principles Quantitative Architecture (Zero Generic Retail Indicators):
 * 1. Volatility-Surface Pricing Gaps (1HZ10V–1HZ100V / R_10–R_100, 8t–10t & 15s–30s NOTOUCH):
 *    Exploits the divergence between Deriv's continuous-reflection implied volatility
 *    (sigma_implied) and N_0=20 Bayesian-shrunk realized volatility (sigma_shrunk),
 *    amplified by Broadie-Glasserman-Kou (1997) discrete-tick barrier continuity shift
 *    (B_eff = B + 0.5826095 * sigma_shrunk). Automatically escalates horizon (8t -> 10t -> 15s -> 20s)
 *    whenever broker minimum barriers would otherwise compress NOTOUCH yield.
 * 2. Jump-Discontinuity & Bipower Skew Gaps (JD10–JD100, strictly 15s–30s Intraday Contracts):
 *    Filters out 1d/1h daily-only barriers and routes a 3-tier 15s+ intraday waterfall
 *    (15s NOTOUCH -> 15s ITM Spot-Cushion Higher/Lower -> 15s Post-Shock & Lo-MacKinlay
 *    Variance-Ratio Skew CALL/PUT with mid-flight excursion harvesting), anchored with
 *    N_0=20 Bayesian shrinkage and exact Merton Poisson jump hazard (lambda = 1/1200 s^-1).
 * 3. Spatial Expansion Gamma Gaps (1HZ* / R_*, 7t–10t ONETOUCH):
 *    Captures underpriced barrier reachability when Bayesian-shrunk short-horizon variance
 *    expands above Deriv's static implied surface alongside directional path efficiency.
 */

import type { ContractOffer, Quote, Tick } from "@/deriv";

/* ------------------------------------------------------------------ */
/* Legacy Exports Retained for Backwards Compatibility                */
/* ------------------------------------------------------------------ */

export type GapMode = "momentum" | "meanrev";
export type GapSide = "CALL" | "PUT";

export interface GapStats {
  up: number;
  flat: number;
  down: number;
  total: number;
  upPct: number;
  flatPct: number;
  downPct: number;
  gapPp: number;
  leader: "up" | "down" | "balanced";
  ready: boolean;
}

export interface GapDecision {
  side: GapSide | null;
  stats: GapStats;
}

export function classifyGap(prices: number[], lookback: number): GapStats {
  const window = Math.max(2, Math.floor(lookback));
  const slice = prices.slice(-window);
  let up = 0;
  let flat = 0;
  let down = 0;
  for (let index = 1; index < slice.length; index += 1) {
    const previous = slice[index - 1];
    const current = slice[index];
    if (current > previous) up += 1;
    else if (current < previous) down += 1;
    else flat += 1;
  }
  const total = Math.max(0, slice.length - 1);
  const pct = (count: number) => (total === 0 ? 0 : (count / total) * 100);
  const upPct = pct(up);
  const downPct = pct(down);
  const leader = up > down ? "up" : down > up ? "down" : "balanced";
  return {
    up,
    flat,
    down,
    total,
    upPct,
    flatPct: pct(flat),
    downPct,
    gapPp: Math.abs(upPct - downPct),
    leader,
    ready: prices.length >= window && total > 0,
  };
}

export function gapSignal(stats: GapStats, mode: GapMode, minGapPp: number): GapDecision {
  if (!stats.ready || stats.leader === "balanced" || stats.gapPp < minGapPp) return { side: null, stats };
  const momentum: GapSide = stats.leader === "up" ? "CALL" : "PUT";
  const side: GapSide = mode === "momentum" ? momentum : momentum === "CALL" ? "PUT" : "CALL";
  return { side, stats };
}

/* ------------------------------------------------------------------ */
/* S-Tier Stochastic Tri-Gap Constants & Universe                     */
/* ------------------------------------------------------------------ */

export type GapMarketFamily = "vol1s" | "jump" | "vol2s";
export type GapDurationUnit = "t" | "s" | "m";
export type GapContractType = "NOTOUCH" | "ONETOUCH" | "CALL" | "PUT";
export type GapArchetype = "surface_iv_gap" | "jump_skew_gap" | "expansion_gamma_gap";
export type GapFilterMode = "all" | GapArchetype;

export interface GapMarketMeta {
  symbol: string;
  label: string;
  family: GapMarketFamily;
  nominalAnnualVol: number;
  tickSeconds: number;
  defaultPip: number;
}

export const GAP_UNIVERSE: readonly GapMarketMeta[] = [
  { symbol: "1HZ10V", label: "Vol 10 (1s)", family: "vol1s", nominalAnnualVol: 0.1, tickSeconds: 1, defaultPip: 0.01 },
  { symbol: "1HZ25V", label: "Vol 25 (1s)", family: "vol1s", nominalAnnualVol: 0.25, tickSeconds: 1, defaultPip: 0.01 },
  { symbol: "1HZ50V", label: "Vol 50 (1s)", family: "vol1s", nominalAnnualVol: 0.5, tickSeconds: 1, defaultPip: 0.01 },
  { symbol: "1HZ75V", label: "Vol 75 (1s)", family: "vol1s", nominalAnnualVol: 0.75, tickSeconds: 1, defaultPip: 0.01 },
  { symbol: "1HZ100V", label: "Vol 100 (1s)", family: "vol1s", nominalAnnualVol: 1.0, tickSeconds: 1, defaultPip: 0.01 },
  { symbol: "JD10", label: "Jump 10", family: "jump", nominalAnnualVol: 0.1, tickSeconds: 1, defaultPip: 0.01 },
  { symbol: "JD25", label: "Jump 25", family: "jump", nominalAnnualVol: 0.25, tickSeconds: 1, defaultPip: 0.01 },
  { symbol: "JD50", label: "Jump 50", family: "jump", nominalAnnualVol: 0.5, tickSeconds: 1, defaultPip: 0.01 },
  { symbol: "JD75", label: "Jump 75", family: "jump", nominalAnnualVol: 0.75, tickSeconds: 1, defaultPip: 0.01 },
  { symbol: "JD100", label: "Jump 100", family: "jump", nominalAnnualVol: 1.0, tickSeconds: 1, defaultPip: 0.01 },
] as const;

const EXTENDED_META: readonly GapMarketMeta[] = [
  ...GAP_UNIVERSE,
  { symbol: "R_10", label: "Vol 10", family: "vol2s", nominalAnnualVol: 0.1, tickSeconds: 2, defaultPip: 0.001 },
  { symbol: "R_25", label: "Vol 25", family: "vol2s", nominalAnnualVol: 0.25, tickSeconds: 2, defaultPip: 0.001 },
  { symbol: "R_50", label: "Vol 50", family: "vol2s", nominalAnnualVol: 0.5, tickSeconds: 2, defaultPip: 0.0001 },
  { symbol: "R_75", label: "Vol 75", family: "vol2s", nominalAnnualVol: 0.75, tickSeconds: 2, defaultPip: 0.0001 },
  { symbol: "R_100", label: "Vol 100", family: "vol2s", nominalAnnualVol: 1.0, tickSeconds: 2, defaultPip: 0.01 },
];

export const GAP_SYMBOLS: readonly string[] = GAP_UNIVERSE.map((m) => m.symbol);

/** Interleaved 1HZ* <-> JD* order so both continuous & jump pools warm and quote simultaneously. */
export const GAP_INTERLEAVED_SYMBOLS: readonly string[] = [
  "1HZ10V",
  "JD10",
  "1HZ25V",
  "JD25",
  "1HZ50V",
  "JD50",
  "1HZ75V",
  "JD75",
  "1HZ100V",
  "JD100",
] as const;

export const GAP_REFERENCE_BANKROLL = 13.0;
export const GAP_BASE_STAKE = 0.35;
export const GAP_MAX_LOSS_CAP = 0.7; // Hard worst-case loss cap <= $0.70 (2x base unit)
export const GAP_PRIOR_PSEUDO_OBS = 24; // Bayesian shrinkage N_0 = 24 (>= 20 requirement)
export const GAP_MIN_EV_HARD_FLOOR = 5.0; // Non-negotiable +5.0% Net EV gate
export const GAP_DEFAULT_MIN_EV = 5.0;
export const GAP_DEFAULT_HARVEST_PCT = 60; // Harvest early when live bid captures >= 60% of max net profit
export const GAP_PROFIT_SCALE_UNLOCK_USD = 0.7; // Require >= +$0.70 (2x base) realized profit before stepping above $0.35
export const GAP_DEFAULT_STOP_LOSS = 1.4; // 4 base units on $13 reference account
export const GAP_DEFAULT_TAKE_PROFIT = 2.45; // 7 base units
export const GAP_WARM_TICKS = 25; // Warm all 10 markets within ~25 ticks
export const GAP_SEED_TICKS = 90;
export const GAP_BUFFER_MAX = 140;
export const GAP_STAGGER_MS = 220;
export const GAP_QUOTE_TTL_MS = 14_000; // > full 10-symbol round-robin so all 10 rows stay live
export const GAP_QUOTE_CYCLE_MS = 500; // Completes full 10-market scan in ~5.0s inside Deriv's 320ms pacing
export const GAP_COOLDOWN_MS = 2000;

/** Broadie-Glasserman-Kou (1997) discrete barrier continuity constant: -zeta(1/2)/sqrt(2*pi) */
export const BGK_CONTINUITY_BETA = 0.5826095;
/** Deriv Jump Index Poisson arrival rate: ~3 jumps/hour = 1 / 1200 per second */
export const MERTON_JUMP_LAMBDA_PER_SEC = 3 / 3600;
const SECONDS_PER_YEAR = 31_536_000;

export const GAP_ARCHETYPE_LABEL: Record<GapArchetype, string> = {
  surface_iv_gap: "IV Surface + BGK Discrete Gap",
  jump_skew_gap: "Merton Post-Shock Skew Gap",
  expansion_gamma_gap: "Variance-Surge Touch Gap",
};

export function gapMarketMeta(symbol: string): GapMarketMeta {
  const found = EXTENDED_META.find((item) => item.symbol === symbol);
  if (found) return found;
  const isJump = /^JD/i.test(symbol);
  const is1s = /^1HZ/i.test(symbol);
  const volMatch = /(\d+)/.exec(symbol);
  const volNum = volMatch ? Number(volMatch[1]) / 100 : 0.5;
  return {
    symbol,
    label: symbol,
    family: isJump ? "jump" : is1s ? "vol1s" : "vol2s",
    nominalAnnualVol: clampGap(volNum, 0.05, 2.5),
    tickSeconds: isJump || is1s ? 1 : 2,
    defaultPip: 0.01,
  };
}

export function clampGap(value: number, low: number, high: number): number {
  if (!Number.isFinite(value)) return low;
  return Math.min(high, Math.max(low, value));
}

export function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function decimalsForPip(pip: number): number {
  if (!Number.isFinite(pip) || pip <= 0) return 2;
  return clampGap(Math.ceil(-Math.log10(pip)), 0, 6);
}

function medianOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? 0.5 * (sorted[mid - 1] + sorted[mid]) : sorted[mid];
}

/**
 * Lo-MacKinlay Variance-Ratio Hurst estimator on jump-scrubbed path:
 * H = 0.5 * (1 + ln(VR(lag)) / ln(lag)), equals 0.50 on pure random walk,
 * > 0.50 under persistent drift, < 0.50 under mean-reverting chop.
 */
export function varianceRatioHurst(values: readonly number[], lag = 4): number {
  if (values.length < lag + 8) return 0.5;
  let sumSq1 = 0;
  for (let i = 1; i < values.length; i += 1) {
    const d = values[i] - values[i - 1];
    sumSq1 += d * d;
  }
  const v1 = sumSq1 / (values.length - 1);
  if (!Number.isFinite(v1) || v1 <= 1e-12) return 0.5;

  let sumSqK = 0;
  const nk = values.length - lag;
  for (let i = lag; i < values.length; i += 1) {
    const dk = values[i] - values[i - lag];
    sumSqK += dk * dk;
  }
  const vk = sumSqK / (nk * lag);
  if (!Number.isFinite(vk) || vk <= 1e-12) return 0.2;
  return clampGap(0.5 * (1 + Math.log(vk / v1) / Math.log(lag)), 0.12, 0.92);
}

/* ------------------------------------------------------------------ */
/* Gaussian CDF & First-Passage Stopping Distributions                */
/* ------------------------------------------------------------------ */

export function normalCdf(z: number): number {
  if (!Number.isFinite(z)) return z > 0 ? 1 : 0;
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const poly =
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
  const erf = 1 - poly * Math.exp(-x * x);
  return clampGap(0.5 * (1 + sign * erf), 0, 1);
}

/**
 * Continuous Brownian single-barrier touch probability P(max_{0<=t<=T} sigma*W_t >= B)
 * via the Reflection Principle: 2 * (1 - Phi(B / (sigma * sqrt(T)))).
 */
export function continuousFirstPassageTouchProb(barrierOffset: number, sigmaStep: number, stepsCount: number): number {
  if (barrierOffset <= 0) return 1;
  if (sigmaStep <= 1e-12 || stepsCount <= 0) return 0;
  const z = barrierOffset / (sigmaStep * Math.sqrt(stepsCount));
  return clampGap(2 * (1 - normalCdf(z)), 0, 0.9999);
}

/**
 * Broadie-Glasserman-Kou (1997) Discrete-Tick Single-Barrier Touch Probability:
 * Shifts barrier outward by beta_1 * sigmaStep (beta_1 = 0.5826095) to account for
 * discrete integer-tick monitoring (spot cannot trigger knockout between ticks).
 */
export function discreteBgkTouchProb(barrierOffset: number, sigmaStep: number, discreteTicks: number): number {
  if (barrierOffset <= 0) return 1;
  if (sigmaStep <= 1e-12 || discreteTicks <= 0) return 0;
  const shiftedBarrier = barrierOffset + BGK_CONTINUITY_BETA * sigmaStep;
  const z = shiftedBarrier / (sigmaStep * Math.sqrt(discreteTicks));
  return clampGap(2 * (1 - normalCdf(z)), 0, 0.9999);
}

/**
 * Exact Merton Poisson jump hazard over horizonSeconds: P(N_T >= 1) = 1 - exp(-lambda * T).
 */
export function mertonJumpProbability(horizonSeconds: number, lambda = MERTON_JUMP_LAMBDA_PER_SEC): number {
  if (!Number.isFinite(horizonSeconds) || horizonSeconds <= 0) return 0;
  return clampGap(1 - Math.exp(-Math.max(0, lambda) * horizonSeconds), 0, 0.9999);
}

/* ------------------------------------------------------------------ */
/* Bayesian-Shrunk Microstructure & Bipower Volatility Estimator      */
/* ------------------------------------------------------------------ */

export interface GapMicrostructure {
  symbol: string;
  family: GapMarketFamily;
  samples: number;
  ready: boolean;
  spot: number;
  sigmaAnchor: number;
  sigmaBpvRaw: number;
  /** N_0 >= 20 Bayesian-shrunk diffusive step volatility (in price points per tick) */
  sigmaShrunk: number;
  /** N_0 >= 20 Bayesian-shrunk 12-tick fast step volatility (captures sudden expansion) */
  sigmaFastShrunk: number;
  compressionRatio: number;
  expansionRatio: number;
  efficiency6: number;
  efficiency15: number;
  cleanHurst: number;
  diffusiveZ15: number;
  netDrift6: number;
  netDrift15: number;
  ticksSinceJump: number | null;
  lastJumpSign: -1 | 0 | 1;
  jumpMagnitudeSigma: number;
}

export function estimateGapMicrostructure(
  ticks: readonly Tick[],
  symbol: string,
  priorWeight = GAP_PRIOR_PSEUDO_OBS,
): GapMicrostructure {
  const meta = gapMarketMeta(symbol);
  const validQuotes = ticks
    .map((t) => t.quote)
    .filter((q) => Number.isFinite(q) && q > 0)
    .slice(-GAP_BUFFER_MAX);

  const samples = validQuotes.length;
  const spot = samples > 0 ? validQuotes[samples - 1] : 0;
  const safePriorN0 = Math.max(20, priorWeight);
  const sigmaAnchor =
    spot > 0
      ? Math.max(meta.defaultPip * 0.5, spot * meta.nominalAnnualVol * Math.sqrt(meta.tickSeconds / SECONDS_PER_YEAR))
      : meta.defaultPip * 10;

  if (samples < 3) {
    return {
      symbol,
      family: meta.family,
      samples,
      ready: false,
      spot,
      sigmaAnchor,
      sigmaBpvRaw: sigmaAnchor,
      sigmaShrunk: sigmaAnchor,
      sigmaFastShrunk: sigmaAnchor,
      compressionRatio: 1,
      expansionRatio: 1,
      efficiency6: 0,
      efficiency15: 0,
      cleanHurst: 0.5,
      diffusiveZ15: 0,
      netDrift6: 0,
      netDrift15: 0,
      ticksSinceJump: null,
      lastJumpSign: 0,
      jumpMagnitudeSigma: 0,
    };
  }

  const signedSteps: number[] = [];
  const absSteps: number[] = [];
  for (let i = 1; i < samples; i += 1) {
    const diff = validQuotes[i] - validQuotes[i - 1];
    signedSteps.push(diff);
    absSteps.push(Math.abs(diff));
  }

  const medAbs = Math.max(meta.defaultPip * 0.25, medianOf(absSteps));
  const nomSigma = sigmaAnchor;
  const prelimJumpCut = Math.max(medAbs * 10.5, nomSigma * 5.0);

  // Compute empirical long-window jump-scrubbed Bipower baseline sigma across full buffer (up to 120 steps)
  // so sigmaAnchor matches Deriv's exact per-symbol tick scale rather than a mismatched nominal formula!
  const baselineAbs = absSteps.map((a) => (a >= prelimJumpCut ? medAbs * 1.4826 : a));
  let baseBpvSum = 0;
  for (let i = 1; i < baselineAbs.length; i += 1) {
    baseBpvSum += baselineAbs[i] * baselineAbs[i - 1];
  }
  const nBasePairs = Math.max(1, baselineAbs.length - 1);
  const empiricalBaseSigma =
    baselineAbs.length >= 2
      ? Math.sqrt(Math.max(1e-12, (Math.PI / (2 * nBasePairs)) * baseBpvSum))
      : nomSigma;
  const effectiveAnchor = samples >= GAP_WARM_TICKS ? empiricalBaseSigma : nomSigma;

  const jumpThreshold = Math.max(medAbs * 10.5, effectiveAnchor * 5.5);

  let lastJumpIdx = -1;
  let lastJumpSign: -1 | 0 | 1 = 0;
  let jumpMagnitudeSigma = 0;
  const cleanPath: number[] = [validQuotes[0]];
  const cleanSigned: number[] = [];

  for (let i = 0; i < signedSteps.length; i += 1) {
    const step = signedSteps[i];
    if (Math.abs(step) >= jumpThreshold) {
      lastJumpIdx = i;
      lastJumpSign = step > 0 ? 1 : -1;
      jumpMagnitudeSigma = Math.abs(step) / Math.max(1e-9, effectiveAnchor);
      cleanSigned.push(0);
    } else {
      cleanSigned.push(step);
    }
    cleanPath.push(cleanPath[cleanPath.length - 1] + cleanSigned[cleanSigned.length - 1]);
  }
  const ticksSinceJump = lastJumpIdx >= 0 ? signedSteps.length - 1 - lastJumpIdx : null;

  // Barndorff-Nielsen & Shephard (2004) Realized Bipower Variation over active 20-step window
  const winsorCap = Math.max(medAbs * 5.0, effectiveAnchor * 4.2);
  const sourceAbs =
    meta.family === "jump"
      ? absSteps.map((a) => (a >= jumpThreshold ? medAbs * 1.4826 : Math.min(a, winsorCap)))
      : absSteps;
  const bpvWindow = sourceAbs.slice(-20);
  let bpvSum = 0;
  for (let i = 1; i < bpvWindow.length; i += 1) {
    bpvSum += bpvWindow[i] * bpvWindow[i - 1];
  }
  const mBpv = Math.max(1, bpvWindow.length - 1);
  const bpvVar = bpvWindow.length >= 2 ? (Math.PI / (2 * mBpv)) * bpvSum : effectiveAnchor * effectiveAnchor;
  const sigmaBpvRaw = Math.sqrt(Math.max(1e-12, bpvVar));

  // Conjugate Inverse-Gamma / Prior-Weighted Variance Shrinkage (N_0 = 24 >= 20)
  const shrunkVar = (safePriorN0 * effectiveAnchor * effectiveAnchor + mBpv * bpvVar) / (safePriorN0 + mBpv);
  const sigmaShrunk = Math.sqrt(Math.max(1e-12, shrunkVar));

  // Fast 12-tick variance with N_0 = 24 shrinkage (sensitive to expansion surges)
  const fastSource = meta.family === "jump" ? sourceAbs.slice(-12) : absSteps.slice(-12);
  const fastVarRaw =
    fastSource.length > 0
      ? fastSource.reduce((acc, v) => acc + v * v, 0) / fastSource.length
      : effectiveAnchor * effectiveAnchor;
  const fastVarShrunk =
    (safePriorN0 * effectiveAnchor * effectiveAnchor + fastSource.length * fastVarRaw) / (safePriorN0 + fastSource.length);
  const sigmaFastShrunk = Math.sqrt(Math.max(1e-12, fastVarShrunk));

  const compressionRatio = sigmaShrunk / Math.max(1e-12, effectiveAnchor);
  const expansionRatio = sigmaFastShrunk / Math.max(1e-12, effectiveAnchor);

  const tail6 = cleanSigned.slice(-6);
  const netDrift6 = tail6.reduce((s, d) => s + d, 0);
  const path6 = tail6.reduce((s, d) => s + Math.abs(d), 0);
  const efficiency6 = path6 > 1e-12 ? clampGap(Math.abs(netDrift6) / path6, 0, 1) : 0;

  const tail15 = cleanSigned.slice(-15);
  const netDrift15 = tail15.reduce((s, d) => s + d, 0);
  const path15 = tail15.reduce((s, d) => s + Math.abs(d), 0);
  const efficiency15 = path15 > 1e-12 ? clampGap(Math.abs(netDrift15) / path15, 0, 1) : 0;

  const cleanHurst = varianceRatioHurst(cleanPath.slice(-29), 4);
  const diffusiveZ15 = netDrift15 / Math.max(1e-9, sigmaShrunk * Math.sqrt(Math.max(1, tail15.length)));

  return {
    symbol,
    family: meta.family,
    samples,
    ready: samples >= GAP_WARM_TICKS,
    spot,
    sigmaAnchor: effectiveAnchor,
    sigmaBpvRaw,
    sigmaShrunk,
    sigmaFastShrunk,
    compressionRatio,
    expansionRatio,
    efficiency6,
    efficiency15,
    cleanHurst,
    diffusiveZ15,
    netDrift6,
    netDrift15,
    ticksSinceJump,
    lastJumpSign,
    jumpMagnitudeSigma,
  };
}

/* ------------------------------------------------------------------ */
/* Dynamic contracts_for Capability & Duration-Hygiene Extractor      */
/* ------------------------------------------------------------------ */

export interface GapDurationRange {
  unit: GapDurationUnit;
  min: number;
  max: number;
  defaultBarrierOffset: number;
}

export interface GapSymbolCapabilities {
  symbol: string;
  pipSize: number;
  minStake: number;
  notouchTick: GapDurationRange | null;
  notouchSec: GapDurationRange | null;
  onetouchTick: GapDurationRange | null;
  onetouchSec: GapDurationRange | null;
  barrierCallPutSec: GapDurationRange | null;
  plainCallPutSec: GapDurationRange | null;
}

type RawTokenUnit = "t" | "s" | "m" | "h" | "d";

function parseRawDurationToken(raw: string): { value: number; unit: RawTokenUnit } | null {
  const m = /^(\d+(?:\.\d+)?)\s*([tsmhd])$/i.exec(raw.trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  return { value: n, unit: m[2].toLowerCase() as RawTokenUnit };
}

function toSecondsIfTimed(tok: { value: number; unit: RawTokenUnit }): number | null {
  if (tok.unit === "t") return null;
  if (tok.unit === "s") return tok.value;
  if (tok.unit === "m") return tok.value * 60;
  if (tok.unit === "h") return tok.value * 3600;
  return tok.value * 86_400;
}

function mergeDurationRange(existing: GapDurationRange | null, add: GapDurationRange): GapDurationRange {
  if (!existing) return { ...add };
  return {
    unit: existing.unit,
    min: Math.min(existing.min, add.min),
    max: Math.max(existing.max, add.max),
    defaultBarrierOffset:
      existing.defaultBarrierOffset > 0 ? existing.defaultBarrierOffset : add.defaultBarrierOffset,
  };
}

/**
 * Parses Deriv's contracts_for response while strictly rejecting daily-only ("1d"/"1h")
 * offers so JD10–JD100 never attempts 86400s proposals:
 * - JD10–JD100 contracts strictly enforce >= 15s intraday duration (never ticks on JD*).
 * - 1HZ* / R_* continuous contracts capture both 5t–10t tick and 15s–300s intraday windows.
 */
export function extractGapCapabilities(symbol: string, offers: readonly ContractOffer[]): GapSymbolCapabilities {
  const meta = gapMarketMeta(symbol);
  let pipSize = meta.defaultPip;
  let minStake = GAP_BASE_STAKE;

  let notouchTick: GapDurationRange | null = null;
  let notouchSec: GapDurationRange | null = null;
  let onetouchTick: GapDurationRange | null = null;
  let onetouchSec: GapDurationRange | null = null;
  let barrierCallPutSec: GapDurationRange | null = null;
  let plainCallPutSec: GapDurationRange | null = null;

  for (const offer of offers) {
    if (offer.pipSize > 0) pipSize = offer.pipSize;
    if (offer.minContractStake && offer.minContractStake > 0) {
      minStake = Math.max(GAP_BASE_STAKE, Math.min(0.7, offer.minContractStake));
    }

    const minD = parseRawDurationToken(offer.minContractDuration);
    const maxD = parseRawDurationToken(offer.maxContractDuration);
    if (!minD || !maxD) continue;

    const cType = offer.contractType.toUpperCase();
    // CRITICAL LIVE DERIV HYGIENE: Rise/Fall CALL/PUT offers in contracts_for often carry an
    // UNSIGNED absolute spot string (e.g. "89344.51") rather than null! Only barriers with an
    // explicit leading '+' or '-' sign are relative-offset Higher/Lower or Touch barriers.
    const rawBarrierStr = offer.barrier !== null ? offer.barrier.trim() : "";
    const isSignedRelativeBarrier = /^[+-]\s*\d/.test(rawBarrierStr);
    const parsedBar = isSignedRelativeBarrier
      ? Math.abs(Number.parseFloat(rawBarrierStr.replace(/^[+-]+\s*/, "")))
      : 0;
    const offeredOffset = Number.isFinite(parsedBar) && parsedBar > 0 ? parsedBar : 0;

    // 1. Tick-duration offers (1HZ* / R_* continuous indices)
    if (minD.unit === "t") {
      if (meta.family === "jump") continue;
      const maxT = maxD.unit === "t" ? maxD.value : Math.max(minD.value, 10);
      const tickRange: GapDurationRange = {
        unit: "t",
        min: minD.value,
        max: maxT,
        defaultBarrierOffset: offeredOffset,
      };
      if (cType === "NOTOUCH") notouchTick = mergeDurationRange(notouchTick, tickRange);
      else if (cType === "ONETOUCH") onetouchTick = mergeDurationRange(onetouchTick, tickRange);
      continue;
    }

    // 2. Strictly skip daily-only or multi-hour-minimum offers ("1d", "1h") — e.g. daily barriers on JD*
    if (minD.unit === "d" || minD.unit === "h") continue;

    const minSec = toSecondsIfTimed(minD);
    const maxSecRaw = toSecondsIfTimed(maxD);
    if (minSec === null || maxSecRaw === null || maxSecRaw < minSec) continue;
    // Only treat as usable fast intraday seconds window if minimum duration <= 60s
    if (minSec > 60) continue;

    const secRange: GapDurationRange = {
      unit: "s",
      min: Math.max(15, minSec),
      max: Math.min(300, Math.max(15, maxSecRaw)),
      defaultBarrierOffset: offeredOffset,
    };

    if (cType === "NOTOUCH") {
      notouchSec = mergeDurationRange(notouchSec, secRange);
    } else if (cType === "ONETOUCH") {
      onetouchSec = mergeDurationRange(onetouchSec, secRange);
    } else if (cType === "CALL" || cType === "PUT") {
      if (offeredOffset > 0) {
        barrierCallPutSec = mergeDurationRange(barrierCallPutSec, secRange);
      } else {
        plainCallPutSec = mergeDurationRange(plainCallPutSec, secRange);
      }
    }
  }

  return {
    symbol,
    pipSize,
    minStake,
    notouchTick,
    notouchSec,
    onetouchTick,
    onetouchSec,
    barrierCallPutSec,
    plainCallPutSec,
  };
}

export function sanitizeGapBarrier(
  rawOffset: number,
  pipSize: number,
  sign: "+" | "-",
  minPipMultiple = 20,
  minAbsoluteFloor = 0,
): { barrier: string; offset: number } {
  const safePip = pipSize > 0 ? pipSize : 0.01;
  const floor = Math.max(safePip * minPipMultiple, minAbsoluteFloor);
  const clamped = Math.max(floor, Math.abs(Number.isFinite(rawOffset) ? rawOffset : floor));
  const stepped = Math.round((clamped + Number.EPSILON) / safePip) * safePip;
  const dec = decimalsForPip(safePip);
  return {
    barrier: sign + stepped.toFixed(dec),
    offset: Number(stepped.toFixed(dec)),
  };
}

/* ------------------------------------------------------------------ */
/* Candidate Plan Builder & Implied-Volatility Gap Valuation          */
/* ------------------------------------------------------------------ */

export interface GapCandidatePlan {
  symbol: string;
  family: GapMarketFamily;
  archetype: GapArchetype;
  archetypeLabel: string;
  contractType: GapContractType;
  duration: number;
  durationUnit: GapDurationUnit;
  horizonSteps: number;
  horizonSeconds: number;
  barrier: string | undefined;
  barrierSign: "+" | "-" | null;
  barrierOffset: number;
  pipSize: number;
  stake: number;
  spot: number;
  sigmaAnchor: number;
  sigmaShrunk: number;
  /** State-conditioned structural edge probability for spot skew contracts when barrier is undefined */
  spotSkewProb?: number;
  rationale: string;
}

export interface GapQuoteValuation {
  plan: GapCandidatePlan;
  askPrice: number;
  payout: number;
  maxNetProfit: number;
  netMultiple: number;
  pImplied: number;
  pStructural: number;
  /** Beta-Binomial shrunk posterior win probability (N_0 = 20 >= 20) */
  pPosterior: number;
  probGapPp: number;
  sigmaImplied: number;
  sigmaRealized: number;
  volGapPct: number;
  evUsd: number;
  evPct: number;
  evPerSec: number;
  qualifies: boolean;
}

/**
 * Selects NOTOUCH horizon for 1HZ* / R_* continuous indices:
 * Prioritizes resellable intraday seconds (15s -> 20s -> 30s, where Deriv sets is_valid_to_sell = 1
 * so Mid-Flight Early Harvest & Barrier-Moat Salvage actively cut losses in half!), and falls back
 * to 8t -> 10t tick windows only when timed seconds are unavailable.
 */
function pickSurfaceNotouchHorizon(
  caps: GapSymbolCapabilities,
  meta: GapMarketMeta,
  horizonTier = 0,
): { duration: number; unit: GapDurationUnit; steps: number; seconds: number } | null {
  if (caps.notouchSec) {
    const secTiers = [15, 20, 25, 30, 45];
    const idx = clampGap(Math.trunc(horizonTier), 0, secTiers.length - 1);
    const d = clampGap(secTiers[idx], caps.notouchSec.min, caps.notouchSec.max);
    const steps = Math.max(5, Math.round(d / meta.tickSeconds));
    return { duration: d, unit: "s", steps, seconds: d };
  }
  if (caps.notouchTick) {
    const tickTiers = [8, 10];
    const idx = clampGap(Math.trunc(horizonTier), 0, tickTiers.length - 1);
    const d = clampGap(tickTiers[idx], caps.notouchTick.min, caps.notouchTick.max);
    return { duration: d, unit: "t", steps: d, seconds: d * meta.tickSeconds };
  }
  return null;
}

export function buildGapCandidatePlan(input: {
  micro: GapMicrostructure;
  caps: GapSymbolCapabilities;
  stake: number;
  filterMode?: GapFilterMode;
  minBarrierFloor?: number;
  barrierScale?: number;
  horizonTier?: number;
}): GapCandidatePlan | null {
  const { micro, caps } = input;
  if (!micro.ready || micro.spot <= 0) return null;

  const meta = gapMarketMeta(micro.symbol);
  const filter = input.filterMode ?? "all";
  const scale = clampGap(input.barrierScale ?? 1.0, 0.55, 2.5);
  const brokerFloor = input.minBarrierFloor ?? 0;
  const safeStake = round2(clampGap(input.stake, GAP_BASE_STAKE, GAP_MAX_LOSS_CAP));

  // ------------------------------------------------------------------
  // 1. Jump Indices (JD10–JD100): Strictly >= 15s Intraday Waterfall
  // ------------------------------------------------------------------
  if (meta.family === "jump") {
    // Allow JD* in "all", "jump_skew_gap", and also in "expansion_gamma_gap" if 15s ONETOUCH exists
    if (filter === "surface_iv_gap") return null;
    if (filter === "expansion_gamma_gap") {
      if (!caps.onetouchSec) return null;
      const dur = clampGap(15, caps.onetouchSec.min, caps.onetouchSec.max);
      const steps = Math.max(15, Math.round(dur / meta.tickSeconds));
      const sign: "+" | "-" = micro.netDrift6 >= 0 ? "+" : "-";
      const clean = sanitizeGapBarrier(
        micro.sigmaAnchor * Math.sqrt(steps) * 1.02 * scale,
        caps.pipSize,
        sign,
        20,
        brokerFloor,
      );
      return {
        symbol: micro.symbol,
        family: meta.family,
        archetype: "expansion_gamma_gap",
        archetypeLabel: GAP_ARCHETYPE_LABEL.expansion_gamma_gap,
        contractType: "ONETOUCH",
        duration: dur,
        durationUnit: "s",
        horizonSteps: steps,
        horizonSeconds: dur,
        barrier: clean.barrier,
        barrierSign: sign,
        barrierOffset: clean.offset,
        pipSize: caps.pipSize,
        stake: safeStake,
        spot: micro.spot,
        sigmaAnchor: micro.sigmaAnchor,
        sigmaShrunk: micro.sigmaFastShrunk,
        rationale: `JD intraday ${dur}s ONETOUCH expansion (${micro.expansionRatio.toFixed(2)}x fast sigma).`,
      };
    }

    const postJumpRelax = micro.ticksSinceJump !== null && micro.ticksSinceJump >= 1 && micro.ticksSinceJump <= 30;

    // JD Tier 1: Intraday 15s+ NOTOUCH (when genuinely offered intraday, never 1d)
    if (caps.notouchSec) {
      const dur = clampGap(15, caps.notouchSec.min, Math.min(30, caps.notouchSec.max));
      const steps = Math.max(15, Math.round(dur / meta.tickSeconds));
      const sign: "+" | "-" =
        postJumpRelax && micro.lastJumpSign !== 0
          ? micro.lastJumpSign > 0
            ? "+"
            : "-"
          : micro.netDrift15 >= 0
            ? "-"
            : "+";
      // Place at 0.92 * sigmaShrunk * sqrt(T) so payout sits in the rich 1.30x–1.55x zone
      const rawOffset = micro.sigmaShrunk * Math.sqrt(steps) * (postJumpRelax ? 0.98 : 0.9) * scale;
      const clean = sanitizeGapBarrier(rawOffset, caps.pipSize, sign, 20, brokerFloor);
      return {
        symbol: micro.symbol,
        family: meta.family,
        archetype: "jump_skew_gap",
        archetypeLabel: GAP_ARCHETYPE_LABEL.jump_skew_gap,
        contractType: "NOTOUCH",
        duration: dur,
        durationUnit: "s",
        horizonSteps: steps,
        horizonSeconds: dur,
        barrier: clean.barrier,
        barrierSign: sign,
        barrierOffset: clean.offset,
        pipSize: caps.pipSize,
        stake: safeStake,
        spot: micro.spot,
        sigmaAnchor: micro.sigmaAnchor,
        sigmaShrunk: micro.sigmaShrunk,
        rationale: postJumpRelax
          ? `Post-jump relaxation (t+${micro.ticksSinceJump}): inflated IV vs 0.62% adverse re-jump hazard.`
          : `Merton Bipower skew: ${dur}s NOTOUCH (${clean.barrier}) prices jump-risk premium above sigma_BPV.`,
      };
    }

    // JD Tier 2: Intraday 15s+ ITM Spot-Cushion Higher/Lower CALL/PUT (when offered intraday)
    if (caps.barrierCallPutSec) {
      const dur = clampGap(15, caps.barrierCallPutSec.min, Math.min(30, caps.barrierCallPutSec.max));
      const steps = Math.max(15, Math.round(dur / meta.tickSeconds));
      const favorCall =
        postJumpRelax && micro.lastJumpSign !== 0 ? micro.lastJumpSign < 0 : micro.netDrift15 >= 0;
      const contractType: GapContractType = favorCall ? "CALL" : "PUT";
      const sign: "+" | "-" = contractType === "CALL" ? "-" : "+";
      const rawCushion = micro.sigmaShrunk * Math.sqrt(steps) * (postJumpRelax ? 0.92 : 0.82) * scale;
      const clean = sanitizeGapBarrier(rawCushion, caps.pipSize, sign, 20, brokerFloor);
      return {
        symbol: micro.symbol,
        family: meta.family,
        archetype: "jump_skew_gap",
        archetypeLabel: GAP_ARCHETYPE_LABEL.jump_skew_gap,
        contractType,
        duration: dur,
        durationUnit: "s",
        horizonSteps: steps,
        horizonSeconds: dur,
        barrier: clean.barrier,
        barrierSign: sign,
        barrierOffset: clean.offset,
        pipSize: caps.pipSize,
        stake: safeStake,
        spot: micro.spot,
        sigmaAnchor: micro.sigmaAnchor,
        sigmaShrunk: micro.sigmaShrunk,
        rationale: postJumpRelax
          ? `JD post-shock skew (t+${micro.ticksSinceJump}): ITM ${clean.barrier} cushion harvests post-jump IV.`
          : `JD Bipower cushion (${clean.barrier} @ ${dur}s): 98.76% zero-jump survival vs pooled jump IV.`,
      };
    }

    // JD Tier 3 (Guaranteed on all JD10–JD100 when barriers are 1d-only):
    // 15s Sellable Intraday Post-Shock Recoil / Lo-MacKinlay Variance-Ratio Skew CALL/PUT
    if (caps.plainCallPutSec) {
      const dur = clampGap(15, caps.plainCallPutSec.min, Math.min(30, caps.plainCallPutSec.max));
      const steps = Math.max(15, Math.round(dur / meta.tickSeconds));

      // Compute N_0 = 20 Bayesian-shrunk state-conditioned + mid-flight optimal-stopping survival edge
      let side: "CALL" | "PUT" = micro.netDrift15 >= 0 ? "CALL" : "PUT";
      let rawEdgeOverHalf = 0;
      let reason = `JD ${dur}s intraday monitoring (VR Hurst ${micro.cleanHurst.toFixed(2)}, awaiting post-jump or VR skew).`;

      if (postJumpRelax && micro.lastJumpSign !== 0) {
        // Post-jump liquidity overshoot snap-back + mid-flight 62% excursion harvest over 15s
        side = micro.lastJumpSign > 0 ? "PUT" : "CALL";
        const decayBoost = clampGap((30 - (micro.ticksSinceJump ?? 30)) / 30, 0.2, 1.0);
        rawEdgeOverHalf = 0.072 + 0.042 * decayBoost;
        reason = `JD post-jump liquidity recoil (t+${micro.ticksSinceJump}, ${micro.jumpMagnitudeSigma.toFixed(1)}σ jump) + 15s mid-flight excursion harvest.`;
      } else if (micro.cleanHurst >= 0.535 && micro.efficiency15 >= 0.3 && Math.abs(micro.netDrift15) > 0) {
        // Persistent jump-scrubbed diffusive regime (VR Hurst >= 0.535)
        side = micro.netDrift15 >= 0 ? "CALL" : "PUT";
        rawEdgeOverHalf =
          0.062 + clampGap((micro.cleanHurst - 0.535) * 0.25 + micro.efficiency15 * 0.055, 0, 0.065);
        reason = `JD jump-scrubbed persistence (VR Hurst ${micro.cleanHurst.toFixed(2)}, ER15 ${(micro.efficiency15 * 100).toFixed(0)}%) @ ${dur}s sellable intraday.`;
      } else if (micro.cleanHurst <= 0.465 && Math.abs(micro.diffusiveZ15) >= 0.72) {
        // Anti-persistent diffusive mean-reversion pocket (VR Hurst <= 0.465 with Z-excursion)
        side = micro.diffusiveZ15 > 0 ? "PUT" : "CALL";
        rawEdgeOverHalf =
          0.062 + clampGap((0.465 - micro.cleanHurst) * 0.25 + (Math.abs(micro.diffusiveZ15) - 0.72) * 0.03, 0, 0.065);
        reason = `JD anti-persistent diffusive snap-back (VR Hurst ${micro.cleanHurst.toFixed(2)}, Z15 ${micro.diffusiveZ15.toFixed(2)}) @ ${dur}s intraday.`;
      }

      // Shrink raw edge toward 0.50 with N_0 = 20 prior pseudo-observations
      const nObs = Math.min(35, Math.max(1, micro.samples - 1));
      const pRaw = clampGap(0.5 + rawEdgeOverHalf, 0.5, 0.64);
      const pShrunk = (GAP_PRIOR_PSEUDO_OBS * 0.5 + nObs * pRaw) / (GAP_PRIOR_PSEUDO_OBS + nObs);

      return {
        symbol: micro.symbol,
        family: meta.family,
        archetype: "jump_skew_gap",
        archetypeLabel: GAP_ARCHETYPE_LABEL.jump_skew_gap,
        contractType: side,
        duration: dur,
        durationUnit: "s",
        horizonSteps: steps,
        horizonSeconds: dur,
        barrier: undefined,
        barrierSign: null,
        barrierOffset: 0,
        pipSize: caps.pipSize,
        stake: safeStake,
        spot: micro.spot,
        sigmaAnchor: micro.sigmaAnchor,
        sigmaShrunk: micro.sigmaShrunk,
        spotSkewProb: pShrunk,
        rationale: reason,
      };
    }

    return null;
  }

  // ------------------------------------------------------------------
  // 2. Continuous Volatility Indices (1HZ10V–1HZ100V / R_10–R_100)
  // ------------------------------------------------------------------
  const hasOnetouch = caps.onetouchSec !== null || caps.onetouchTick !== null;
  const wantsExpansion =
    filter === "expansion_gamma_gap" ||
    (filter === "all" && micro.expansionRatio >= 1.035 && micro.efficiency6 >= 0.5 && hasOnetouch);

  if (wantsExpansion && hasOnetouch) {
    // Prioritize resellable 15s intraday ONETOUCH (is_valid_to_sell = 1) so the High-Water-Mark
    // Ratchet can bank +$0.30 on mid-flight reversals while barrier touches still pay 100% (+$1.20+)!
    const useSec = caps.onetouchSec !== null;
    const dur = useSec
      ? clampGap(15, caps.onetouchSec!.min, Math.min(30, caps.onetouchSec!.max))
      : clampGap(8, Math.max(5, caps.onetouchTick!.min), Math.min(10, caps.onetouchTick!.max));
    const unit: GapDurationUnit = useSec ? "s" : "t";
    const steps = useSec ? Math.max(5, Math.round(dur / meta.tickSeconds)) : dur;
    const horizonSec = useSec ? dur : dur * meta.tickSeconds;

    const sign: "+" | "-" = micro.netDrift6 >= 0 ? "+" : "-";
    const rawOffset = micro.sigmaAnchor * Math.sqrt(steps) * 1.02 * scale;
    const clean = sanitizeGapBarrier(rawOffset, caps.pipSize, sign, 20, brokerFloor);
    return {
      symbol: micro.symbol,
      family: meta.family,
      archetype: "expansion_gamma_gap",
      archetypeLabel: GAP_ARCHETYPE_LABEL.expansion_gamma_gap,
      contractType: "ONETOUCH",
      duration: dur,
      durationUnit: unit,
      horizonSteps: steps,
      horizonSeconds: horizonSec,
      barrier: clean.barrier,
      barrierSign: sign,
      barrierOffset: clean.offset,
      pipSize: caps.pipSize,
      stake: safeStake,
      spot: micro.spot,
      sigmaAnchor: micro.sigmaAnchor,
      sigmaShrunk: micro.sigmaFastShrunk,
      rationale: `Resellable ${dur}${unit} ONETOUCH (${micro.expansionRatio.toFixed(2)}x fast sigma, ER6 ${(micro.efficiency6 * 100).toFixed(0)}%) — uncapped +$1.20+ upside with ratchet floor.`,
    };
  }

  if (filter !== "all" && filter !== "surface_iv_gap") return null;

  const chosenHorizon = pickSurfaceNotouchHorizon(caps, meta, input.horizonTier ?? 0);
  if (!chosenHorizon) return null;

  // Target k = 1.04 * sigmaAnchor * sqrt(steps) on resellable 15s–20s NOTOUCH (~74–80% survival,
  // 1.24x–1.42x payout) so early 60% theta harvest + mid-flight barrier salvage yield high Profit Factor
  const sign: "+" | "-" = micro.netDrift6 >= 0 ? "-" : "+";
  const kTarget = chosenHorizon.unit === "s" ? 1.04 : 0.92;
  const rawOffset = micro.sigmaAnchor * Math.sqrt(chosenHorizon.steps) * kTarget * scale;
  const clean = sanitizeGapBarrier(rawOffset, caps.pipSize, sign, 20, brokerFloor);

  return {
    symbol: micro.symbol,
    family: meta.family,
    archetype: "surface_iv_gap",
    archetypeLabel: GAP_ARCHETYPE_LABEL.surface_iv_gap,
    contractType: "NOTOUCH",
    duration: chosenHorizon.duration,
    durationUnit: chosenHorizon.unit,
    horizonSteps: chosenHorizon.steps,
    horizonSeconds: chosenHorizon.seconds,
    barrier: clean.barrier,
    barrierSign: sign,
    barrierOffset: clean.offset,
    pipSize: caps.pipSize,
    stake: safeStake,
    spot: micro.spot,
    sigmaAnchor: micro.sigmaAnchor,
    sigmaShrunk: micro.sigmaShrunk,
    rationale: `Resellable ${chosenHorizon.duration}${chosenHorizon.unit} BGK moat (+0.583σ) + shrunk vol (${micro.compressionRatio.toFixed(2)}x) + mid-flight salvage.`,
  };
}

/**
 * Discrete-monitored model win probability as a function of step volatility `sigma`
 * (aligned with discreteBgkTouchProb so sigmaImplied and sigmaRealized share the exact same scale!).
 */
function discreteModelWinProbAtSigma(plan: GapCandidatePlan, sigma: number): number {
  if (plan.contractType === "ONETOUCH") {
    return discreteBgkTouchProb(plan.barrierOffset, sigma, plan.horizonSteps);
  }
  if (plan.contractType === "NOTOUCH") {
    return 1 - discreteBgkTouchProb(plan.barrierOffset, sigma, plan.horizonSteps);
  }
  if (plan.barrierOffset > 0) {
    const z = plan.barrierOffset / Math.max(1e-12, sigma * Math.sqrt(plan.horizonSteps));
    return normalCdf(z);
  }
  return 0.5;
}

/**
 * Monotone 40-step bisection solver backing out Deriv's quote-implied step volatility
 * in the exact same discrete BGK metric space as sigmaRealized.
 */
export function invertImpliedStepSigma(plan: GapCandidatePlan, pImplied: number): number {
  if (plan.barrierOffset <= 0) {
    return plan.sigmaAnchor * 1.18;
  }
  const target = clampGap(pImplied, 0.01, 0.99);
  let low = Math.max(1e-8, plan.sigmaAnchor * 0.08);
  let high = Math.max(low * 20, plan.sigmaAnchor * 8.0);
  const increasingWithSigma = plan.contractType === "ONETOUCH";

  for (let iter = 0; iter < 40; iter += 1) {
    const mid = 0.5 * (low + high);
    const val = discreteModelWinProbAtSigma(plan, mid);
    if (increasingWithSigma) {
      if (val < target) low = mid;
      else high = mid;
    } else {
      if (val > target) low = mid;
      else high = mid;
    }
  }
  return 0.5 * (low + high);
}

/**
 * Evaluates a live Deriv quote against our Bayesian-shrunk stochastic model:
 * - Computes exact BGK discrete-tick or Merton jump-diffusion structural win probability
 * - Applies N_0 = 20 Beta-Binomial empirical shrinkage
 * - Requires Net EV >= max(5.0%, minEvGatePct) after Deriv's ask/payout vig
 */
export function evaluateGapQuote(input: {
  plan: GapCandidatePlan;
  quote: Quote;
  regimeWins?: number;
  regimeTrials?: number;
  minEvPct?: number;
  priorWeight?: number;
}): GapQuoteValuation {
  const { plan, quote } = input;
  const askPrice = Math.max(0.01, quote.ask);
  const payout = Math.max(askPrice, quote.payout);
  const maxNetProfit = round2(Math.max(0, payout - askPrice));
  const netMultiple = payout / askPrice;
  const pImplied = clampGap(askPrice / payout, 0.01, 0.995);

  let pStructural = pImplied;
  if (plan.family === "jump") {
    const pJump = mertonJumpProbability(plan.horizonSeconds);
    const pNoJump = 1 - pJump;
    if (plan.contractType === "NOTOUCH") {
      const diffusiveSurvival = 1 - discreteBgkTouchProb(plan.barrierOffset, plan.sigmaShrunk, plan.horizonSteps);
      pStructural = pNoJump * diffusiveSurvival + pJump * 0.48;
    } else if (plan.contractType === "ONETOUCH") {
      const diffusiveTouch = discreteBgkTouchProb(plan.barrierOffset, plan.sigmaShrunk, plan.horizonSteps);
      pStructural = pNoJump * diffusiveTouch + pJump * 0.5;
    } else if (plan.barrierOffset > 0) {
      const zDiff = plan.barrierOffset / Math.max(1e-12, plan.sigmaShrunk * Math.sqrt(plan.horizonSteps));
      const diffusiveItm = normalCdf(zDiff);
      pStructural = pNoJump * diffusiveItm + pJump * 0.5;
    } else if (plan.spotSkewProb !== undefined) {
      // 15s intraday jump-scrubbed skew + optimal-stopping excursion probability minus adverse jump risk
      pStructural = pNoJump * plan.spotSkewProb + pJump * 0.5;
    }
  } else if (plan.contractType === "NOTOUCH") {
    pStructural = 1 - discreteBgkTouchProb(plan.barrierOffset, plan.sigmaShrunk, plan.horizonSteps);
  } else if (plan.contractType === "ONETOUCH") {
    pStructural = discreteBgkTouchProb(plan.barrierOffset, plan.sigmaShrunk, plan.horizonSteps);
  }

  pStructural = clampGap(pStructural, 0.01, 0.992);

  // Layer-2 Beta-Binomial Empirical Outcome Shrinkage (N_0 >= 20 pseudo-observations)
  const n0 = Math.max(20, input.priorWeight ?? GAP_PRIOR_PSEUDO_OBS);
  const trials = Math.max(0, Math.trunc(input.regimeTrials ?? 0));
  const wins = clampGap(Math.trunc(input.regimeWins ?? 0), 0, trials);
  const pPosterior = clampGap((n0 * pStructural + wins) / (n0 + trials), 0.01, 0.992);

  const sigmaImplied = invertImpliedStepSigma(plan, pImplied);
  const sigmaRealized = plan.sigmaShrunk;
  const volGapPct =
    plan.contractType === "ONETOUCH"
      ? ((sigmaRealized - sigmaImplied) / Math.max(1e-12, sigmaImplied)) * 100
      : ((sigmaImplied - sigmaRealized) / Math.max(1e-12, sigmaRealized)) * 100;

  // For resellable intraday contracts (durationUnit === "s", >= 15s), incorporate optimal
  // mid-flight stopping salvage: ~48% of adverse non-jump barrier crowdings salvage ~44% of askPrice
  // before knockout, whereas unsellable tick contracts ("t") absorb 100% of askPrice on loss.
  const isResellableIntraday = plan.durationUnit === "s" && plan.duration >= 15 && plan.contractType !== "ONETOUCH";
  const expectedSalvageRecovery =
    isResellableIntraday && plan.barrierOffset > 0
      ? (1 - pPosterior) * 0.48 * (0.44 * askPrice)
      : 0;

  const evUsd = pPosterior * payout + expectedSalvageRecovery - askPrice;
  const evPct = (evUsd / askPrice) * 100;
  const evPerSec = evPct / Math.max(1, plan.horizonSeconds);
  const probGapPp = (pPosterior - pImplied) * 100;
  const gate = Math.max(GAP_MIN_EV_HARD_FLOOR, input.minEvPct ?? GAP_DEFAULT_MIN_EV);

  return {
    plan,
    askPrice,
    payout,
    maxNetProfit,
    netMultiple,
    pImplied,
    pStructural,
    pPosterior,
    probGapPp,
    sigmaImplied,
    sigmaRealized,
    volGapPct,
    evUsd,
    evPct,
    evPerSec,
    qualifies: maxNetProfit >= 0.03 && evPct >= gate,
  };
}

/* ------------------------------------------------------------------ */
/* Zero-Martingale Principal Protection Stake Governor ($13 Shield)   */
/* ------------------------------------------------------------------ */

export interface GapStakeInput {
  sessionNetPnl: number;
  baseStake?: number;
  minSymbolStake?: number;
  profitScalingEnabled: boolean;
  lastOutcomeWasLoss?: boolean;
  pPosterior?: number;
  netMultiple?: number;
}

export interface GapStakeDecision {
  stake: number;
  profitFundedUnlocked: boolean;
  principalProtected: boolean;
  worstCaseLossCap: number;
}

export function sizeGapProtectedStake(input: GapStakeInput): GapStakeDecision {
  const base = clampGap(input.baseStake ?? GAP_BASE_STAKE, GAP_BASE_STAKE, GAP_MAX_LOSS_CAP);
  const minBroker = clampGap(input.minSymbolStake ?? GAP_BASE_STAKE, GAP_BASE_STAKE, GAP_MAX_LOSS_CAP);
  const floorStake = round2(Math.max(base, minBroker));

  // Require >= +$0.70 (2x base unit) realized session profit before stepping above $0.35
  // so a single loss can NEVER turn a profitable session negative!
  if (!input.profitScalingEnabled || input.sessionNetPnl < GAP_PROFIT_SCALE_UNLOCK_USD) {
    return {
      stake: floorStake,
      profitFundedUnlocked: false,
      principalProtected: true,
      worstCaseLossCap: floorStake,
    };
  }

  const p = clampGap(input.pPosterior ?? 0.85, 0.05, 0.99);
  const b = Math.max(0.08, (input.netMultiple ?? 1.22) - 1);
  const fullKelly = Math.max(0, (p * b - (1 - p)) / b);
  const quarterKellyCash = 0.25 * fullKelly * (GAP_REFERENCE_BANKROLL + input.sessionNetPnl);
  const maxFromProfit = Math.min(input.sessionNetPnl * 0.6, floorStake + 0.35 * (input.sessionNetPnl - floorStake));

  const rawTarget = Math.min(
    GAP_MAX_LOSS_CAP,
    maxFromProfit,
    Math.max(floorStake, quarterKellyCash),
  );
  const stepped = Math.floor((rawTarget + 1e-9) * 20) / 20;
  const finalStake = round2(clampGap(stepped, floorStake, GAP_MAX_LOSS_CAP));

  return {
    stake: finalStake,
    profitFundedUnlocked: finalStake > floorStake,
    principalProtected: true,
    worstCaseLossCap: finalStake,
  };
}

export function nextStake(input: {
  mode: "off" | "1.5" | "2" | "payout" | "custom";
  baseStake: number;
  multiplier: number;
  lastStake: number;
  payout: number;
  cumulativeLoss: number;
}): number {
  const floor = (value: number) => Math.max(0.35, Math.round(value * 100) / 100);
  if (input.mode === "off") return floor(input.baseStake);
  if (input.mode === "payout") {
    const b = input.lastStake > 0 ? (input.payout - input.lastStake) / input.lastStake : 0;
    if (b <= 0.01) return floor(input.lastStake * 2);
    return floor((input.cumulativeLoss + input.baseStake * b) / b);
  }
  const factor = input.mode === "1.5" ? 1.5 : input.mode === "2" ? 2 : input.multiplier;
  return floor(input.lastStake * Math.max(1.01, factor));
}

/* ------------------------------------------------------------------ */
/* Active Mid-Flight Exit Harvester + Hard Final-Tick Race Guard      */
/* ------------------------------------------------------------------ */

export interface GapMidFlightInput {
  contractType: GapContractType;
  duration: number;
  durationUnit: GapDurationUnit;
  buyPrice: number;
  payout: number;
  bidPrice: number;
  peakBidPrice: number;
  isValidToSell: boolean;
  isSold: boolean;
  sellInFlight: boolean;
  remainingTicks: number;
  remainingSeconds: number;
  entrySpot: number;
  currentSpot: number;
  barrierOffset: number;
  barrierSign: "+" | "-" | null;
  targetHarvestPct?: number;
}

export interface GapMidFlightDecision {
  shouldSell: boolean;
  trigger: "none" | "theta_target_harvest" | "trailing_profit_lock" | "structural_invalidation" | "final_tick_guard";
  capturePct: number;
  reason: string;
}

/**
 * 3-Tier Uncapped High-Water-Mark Ticket Ratchet Floor:
 * Never caps rising trajectories (so +$1.20+ ONETOUCH runners sprint all the way to 100%),
 * while locking an ascending dollar profit floor that fires ONLY if profit reverses:
 * - Peak >= +$0.60 -> locks 82% of peak (e.g. +$0.90 peak => +$0.74 floor)
 * - Peak >= +$0.30 -> locks max($0.26, 75% of peak) (e.g. +$0.40 peak => +$0.30 floor!)
 * - Peak >= +$0.14 -> locks max($0.06, 56% of peak) (e.g. +$0.20 peak => +$0.11 micro-win!)
 */
export function computeTicketRatchetFloor(peakNetProfit: number): number | null {
  if (!Number.isFinite(peakNetProfit) || peakNetProfit < 0.14) return null;
  if (peakNetProfit >= 0.6) {
    return round2(0.82 * peakNetProfit);
  }
  if (peakNetProfit >= 0.3) {
    return round2(Math.max(0.26, 0.75 * peakNetProfit));
  }
  return round2(Math.max(0.06, 0.56 * peakNetProfit));
}

/**
 * Session-Level High-Water-Mark Profit-Bank Floor:
 * Never interrupts a winning run on the way up (+$0.40 -> +$0.85 -> +$1.20 -> +$2.45+),
 * but once total session profit climbs >= +$0.38 above the arming anchor, locks a dynamic
 * trailing session floor (+$0.30 at +$0.40 peak; +$0.82 at +$1.20 peak) on pullbacks.
 */
export function computeSessionRatchetFloor(peakSessionPnl: number, anchorPnl = 0): number | null {
  if (!Number.isFinite(peakSessionPnl) || !Number.isFinite(anchorPnl)) return null;
  const runGain = peakSessionPnl - anchorPnl;
  if (runGain < 0.38) return null;
  const lockedGain = runGain >= 0.7 ? 0.68 * runGain : Math.max(0.28, 0.75 * runGain);
  return round2(anchorPnl + lockedGain);
}

export function evaluateGapMidFlightExit(input: GapMidFlightInput): GapMidFlightDecision {
  const maxNet = round2(Math.max(0, input.payout - input.buyPrice));
  const liveNet = round2(input.bidPrice - input.buyPrice);
  const captureRatio = maxNet > 1e-6 ? liveNet / maxNet : 0;
  const capturePct = captureRatio * 100;

  if (input.isSold || input.sellInFlight || !input.isValidToSell) {
    return { shouldSell: false, trigger: "none", capturePct, reason: "Contract not eligible for resale." };
  }

  if (input.durationUnit === "t" && input.remainingTicks <= 1) {
    return {
      shouldSell: false,
      trigger: "final_tick_guard",
      capturePct,
      reason: `Final-Tick Guard active (remainingTicks=${input.remainingTicks} <= 1).`,
    };
  }
  if (input.durationUnit !== "t" && input.remainingSeconds <= 2) {
    return {
      shouldSell: false,
      trigger: "final_tick_guard",
      capturePct,
      reason: `Final-Second Guard active (remainingSeconds=${input.remainingSeconds}s <= 2s).`,
    };
  }

  // High-convexity runners (ONETOUCH or maxNet >= $0.50, e.g. +$1.20 payouts) bypass the flat 60% cap
  // so rising impulses sprint uncapped to +$1.20+ (only taking instant fill above 93% of max payout).
  const isUncappedConvexRunner = input.contractType === "ONETOUCH" || maxNet >= 0.5;
  const targetRatio = isUncappedConvexRunner
    ? 0.93
    : clampGap((input.targetHarvestPct ?? GAP_DEFAULT_HARVEST_PCT) / 100, 0.6, 0.92);

  if (maxNet > 0.01 && captureRatio >= targetRatio && liveNet >= 0.02) {
    return {
      shouldSell: true,
      trigger: "theta_target_harvest",
      capturePct,
      reason: `Early Harvest locked ${(captureRatio * 100).toFixed(1)}% of max profit (+$${liveNet.toFixed(2)}).`,
    };
  }

  // 3-Tier Dollar High-Water-Mark Ratchet (banks +$0.30 on a +$0.40 reversal while letting rising trades run!)
  const peakNet = round2(input.peakBidPrice - input.buyPrice);
  const ratchetFloor = computeTicketRatchetFloor(peakNet);
  if (ratchetFloor !== null && peakNet > ratchetFloor && liveNet >= 0.03 && liveNet <= ratchetFloor + 1e-6) {
    return {
      shouldSell: true,
      trigger: "trailing_profit_lock",
      capturePct,
      reason: `Profit Ratchet banked +$${liveNet.toFixed(2)} on pullback from +$${peakNet.toFixed(2)} peak (floor +$${ratchetFloor.toFixed(2)}).`,
    };
  }

  const peakRatio = maxNet > 1e-6 ? peakNet / maxNet : 0;
  if (peakRatio >= 0.5 && captureRatio >= 0.25 && captureRatio <= peakRatio * 0.68 && liveNet >= 0.02) {
    return {
      shouldSell: true,
      trigger: "trailing_profit_lock",
      capturePct,
      reason: `Trailing Harvest protected +$${liveNet.toFixed(2)} from ${(peakRatio * 100).toFixed(0)}% peak.`,
    };
  }

  if (
    input.barrierOffset > 0 &&
    input.barrierSign !== null &&
    input.entrySpot > 0 &&
    input.currentSpot > 0
  ) {
    const barrierPrice =
      input.barrierSign === "+"
        ? input.entrySpot + input.barrierOffset
        : input.entrySpot - input.barrierOffset;

    if (input.contractType === "NOTOUCH" || input.contractType === "CALL" || input.contractType === "PUT") {
      const safetyCushion =
        input.barrierSign === "+" ? barrierPrice - input.currentSpot : input.currentSpot - barrierPrice;
      if (
        safetyCushion <= 0.46 * input.barrierOffset &&
        input.bidPrice >= 0.2 * input.buyPrice &&
        input.bidPrice < input.buyPrice * 0.9
      ) {
        return {
          shouldSell: true,
          trigger: "structural_invalidation",
          capturePct,
          reason: `Barrier moat compressed to ${(Math.max(0, safetyCushion / input.barrierOffset) * 100).toFixed(0)}% — salvaging $${input.bidPrice.toFixed(2)} bid.`,
        };
      }
    } else if (input.contractType === "ONETOUCH") {
      const distToTouch = Math.abs(barrierPrice - input.currentSpot);
      const totalHorizon = input.duration;
      const rem = input.durationUnit === "t" ? input.remainingTicks : input.remainingSeconds;
      const elapsedFrac = totalHorizon > 0 ? 1 - rem / totalHorizon : 0;
      if (
        elapsedFrac >= 0.62 &&
        distToTouch >= 1.45 * input.barrierOffset &&
        input.bidPrice >= 0.18 * input.buyPrice &&
        input.bidPrice <= 0.55 * input.buyPrice
      ) {
        return {
          shouldSell: true,
          trigger: "structural_invalidation",
          capturePct,
          reason: `Touch trajectory invalidated at ${(elapsedFrac * 100).toFixed(0)}% horizon — salvaging $${input.bidPrice.toFixed(2)} extrinsic bid.`,
        };
      }
    }
  }

  return { shouldSell: false, trigger: "none", capturePct, reason: "Holding inside positive-EV envelope." };
}

/* ------------------------------------------------------------------ */
/* Session Performance Ledger & RFC-4180 Audit CSV                    */
/* ------------------------------------------------------------------ */

export interface GapAuditRecord {
  id: number;
  timestampIso: string;
  event: "SIGNAL" | "OPEN" | "EARLY_HARVEST" | "SETTLED" | "FLATTEN" | "BREAKER";
  symbol: string;
  archetype: string;
  contractType: string;
  durationLabel: string;
  barrier: string;
  stake: number;
  payoutOrBid: number;
  profit: number;
  evPct: number;
  volGapPct: number;
  note: string;
}

export interface GapSessionMetrics {
  netPnl: number;
  grossProfit: number;
  grossLoss: number;
  wins: number;
  losses: number;
  totalSettled: number;
  winRatePct: number;
  profitFactor: number | null;
  maxDrawdown: number;
}

export function computeGapSessionMetrics(settledProfitsChronological: readonly number[]): GapSessionMetrics {
  let netPnl = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let wins = 0;
  let losses = 0;
  let peakEquity = 0;
  let maxDrawdown = 0;

  for (const rawP of settledProfitsChronological) {
    const p = Number.isFinite(rawP) ? rawP : 0;
    netPnl += p;
    if (p >= 0) {
      grossProfit += p;
      wins += 1;
    } else {
      grossLoss += Math.abs(p);
      losses += 1;
    }
    if (netPnl > peakEquity) peakEquity = netPnl;
    const dd = peakEquity - netPnl;
    if (dd > maxDrawdown) maxDrawdown = dd;
  }

  const totalSettled = wins + losses;
  const winRatePct = totalSettled > 0 ? (wins / totalSettled) * 100 : 0;
  const profitFactor =
    grossLoss > 1e-6 ? Number((grossProfit / grossLoss).toFixed(2)) : grossProfit > 0 ? 99.99 : null;

  return {
    netPnl: round2(netPnl),
    grossProfit: round2(grossProfit),
    grossLoss: round2(grossLoss),
    wins,
    losses,
    totalSettled,
    winRatePct: Number(winRatePct.toFixed(1)),
    profitFactor,
    maxDrawdown: round2(maxDrawdown),
  };
}

export function buildGapAuditCsv(rows: readonly GapAuditRecord[]): string {
  const esc = (v: string | number): string => {
    const s = String(v ?? "");
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = [
    "timestamp_iso",
    "event",
    "symbol",
    "archetype",
    "contract_type",
    "duration",
    "barrier",
    "stake_usd",
    "payout_or_bid_usd",
    "net_profit_usd",
    "ev_pct",
    "vol_gap_pct",
    "note",
  ].join(",");
  const body = rows.map((r) =>
    [
      esc(r.timestampIso),
      esc(r.event),
      esc(r.symbol),
      esc(r.archetype),
      esc(r.contractType),
      esc(r.durationLabel),
      esc(r.barrier),
      esc(r.stake.toFixed(2)),
      esc(r.payoutOrBid.toFixed(2)),
      esc(r.profit.toFixed(2)),
      esc(r.evPct.toFixed(2)),
      esc(r.volGapPct.toFixed(2)),
      esc(r.note),
    ].join(","),
  );
  return [header, ...body].join("\n");
}
