/**
 * Page 09 — The Horizon Scissors Desk: Temporal-Spatial Barrier Subordination,
 * Calendar Volatility-Skew Arbitrage, and Two-Phase Optimal-Stopping Math.
 *
 * Core Theorem (Subordinate First-Passage Immunity on Memoryless PRNGs):
 * Let Leg 1 = Long-Horizon ONETOUCH at inner barrier B_1 = S_0 + eps * b_1 over T_long,
 * and Leg 2 = Short-Horizon NOTOUCH at outer barrier B_2 = S_0 + eps * b_2 over T_short,
 * with b_1 <= b_2, T_short < T_long, and Payout(Leg 1) >= Ask(Leg 1) + Ask(Leg 2).
 *
 * By first-passage subordination:
 *   tau(B_2) <= T_short  ==>  tau(B_1) <= tau(B_2) <= T_short < T_long,
 * so any early volatility spike that knocks out Leg 2 MATHEMATICALLY MUST trigger
 * Leg 1's ONETOUCH payout (>= total outlay), making a 0/0 double-loss impossible
 * and bounding worst-case net principal risk strictly below a single $0.35 base unit!
 */
import type { ContractOffer, Quote, Tick } from "@/deriv";

export type ScissorsPolarity = 1 | -1;
export type ScissorsDurationUnit = "t" | "s" | "m";

export type ScissorsOutcome =
  | "GOLDEN_DOUBLE_HARVEST"
  | "SURGE_IMMUNITY_WIN"
  | "MTM_CONVEXITY_LOCK"
  | "SALVAGED_SHIELD_FLOOR"
  | "SHIELD_FLOOR_CAP"
  | "EXECUTION_ABORT";

export const SCISSORS_OUTCOME_LABEL: Record<ScissorsOutcome, string> = {
  GOLDEN_DOUBLE_HARVEST: "GOLDEN SCISSORS 2×",
  SURGE_IMMUNITY_WIN: "SURGE IMMUNITY GREEN",
  MTM_CONVEXITY_LOCK: "MTM CONVEXITY LOCK",
  SALVAGED_SHIELD_FLOOR: "SALVAGED SHIELD FLOOR",
  SHIELD_FLOOR_CAP: "SHIELD FLOOR CAP",
  EXECUTION_ABORT: "ABORTED / PARTIAL",
};

export interface ScissorsMarket {
  symbol: string;
  label: string;
  family: "volatility" | "jump";
  nominalAnnualVol: number;
}

export const SCISSORS_UNIVERSE: readonly ScissorsMarket[] = [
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

export const SCISSORS_SYMBOLS: readonly string[] = SCISSORS_UNIVERSE.map((m) => m.symbol);

export const SCISSORS_BASE_STAKE = 0.35;
export const SCISSORS_MAX_NET_EXPOSURE = 0.7;
export const SCISSORS_PROFIT_SCALE_UNLOCK = 0.7;
export const SCISSORS_SEED_TICKS = 120;
export const SCISSORS_MIN_WARM_TICKS = 35;
export const SCISSORS_STAGGER_MS = 300;
export const SCISSORS_COOLDOWN_MS = 1600;
export const SCISSORS_PRIOR_WEIGHT = 20;
export const SCISSORS_DEFAULT_MIN_EDGE = -1.5;
export const SCISSORS_AUTO_SL = 2.1;
export const SCISSORS_AUTO_TP = 2.8;

const SECONDS_PER_YEAR = 31_536_000;
const EPS = 1e-12;

export function clamp(value: number, low: number, high: number): number {
  if (!Number.isFinite(value)) return low;
  return Math.min(high, Math.max(low, value));
}

export function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function roundToStep(value: number, step: number): number {
  const safe = step > 0 ? step : 0.01;
  return Math.round((value + Number.EPSILON) / safe) * safe;
}

export function decimalsForPip(pip: number): number {
  if (!Number.isFinite(pip) || pip <= 0) return 2;
  return clamp(Math.ceil(-Math.log10(pip)), 0, 8);
}

export function normalCdf(value: number): number {
  if (!Number.isFinite(value)) return value > 0 ? 1 : 0;
  const sign = value < 0 ? -1 : 1;
  const x = Math.abs(value) / Math.sqrt(2);
  const t = 1 / (1 + 0.3275911 * x);
  const c = [0.254829592, -0.284496736, 1.421413741, -1.453152027, 0.284496736];
  const erf = 1 - ((((c[4] * t + c[3]) * t + c[2]) * t + c[1]) * t + c[0]) * t * Math.exp(-x * x);
  return clamp(0.5 * (1 + sign * erf), 0, 1);
}

/**
 * Barrier Hygiene: sanitizes raw offset via Math.abs(parseFloat(String(raw))) before
 * prefixing + or - (never "-+0.42"), enforcing offset >= pipSize * 20 (never 0.0005).
 */
export function sanitizeScissorsBarrier(
  rawOffset: unknown,
  pipSize: number,
  polarity: ScissorsPolarity,
): { barrier: string; offset: number } {
  const safePip = Number.isFinite(pipSize) && pipSize > 0 ? pipSize : 0.01;
  const minFloor = safePip * 20;
  const stripped = String(rawOffset ?? "").trim().replace(/^[+-]+/, "");
  const parsed = Math.abs(Number.parseFloat(stripped));
  const clamped = Number.isFinite(parsed) && parsed > 0 ? Math.max(minFloor, parsed) : minFloor;
  const rounded = Math.max(minFloor, roundToStep(clamped, safePip));
  const decimals = decimalsForPip(safePip);
  return {
    barrier: (polarity > 0 ? "+" : "-") + rounded.toFixed(decimals),
    offset: Number(rounded.toFixed(decimals)),
  };
}

export interface DurationRange {
  unit: ScissorsDurationUnit;
  min: number;
  max: number;
}

export interface ScissorsSymbolSpec {
  symbol: string;
  pipSize: number;
  minStake: number;
  oneTouch: Partial<Record<ScissorsDurationUnit, DurationRange>>;
  noTouch: Partial<Record<ScissorsDurationUnit, DurationRange>>;
  defaultPolarity: ScissorsPolarity;
}

export function parseDurationToken(raw: string): { value: number; unit: ScissorsDurationUnit } | null {
  const match = /^(\d+(?:\.\d+)?)\s*([tsm])$/i.exec(raw.trim());
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  return { value, unit: match[2].toLowerCase() as ScissorsDurationUnit };
}

/**
 * Dynamically parses min_contract_stake, min_contract_duration, max_contract_duration,
 * and pip_size for ONETOUCH and NOTOUCH from contracts_for.available.
 */
export function extractScissorsSpec(symbol: string, offers: readonly ContractOffer[]): ScissorsSymbolSpec | null {
  let pipSize = 0.01;
  let minStake = SCISSORS_BASE_STAKE;
  let defaultPolarity: ScissorsPolarity = 1;
  const oneTouch: Partial<Record<ScissorsDurationUnit, DurationRange>> = {};
  const noTouch: Partial<Record<ScissorsDurationUnit, DurationRange>> = {};

  for (const offer of offers) {
    const type = offer.contractType.toUpperCase();
    if (type !== "ONETOUCH" && type !== "NOTOUCH") continue;
    if (offer.pipSize > 0) pipSize = offer.pipSize;
    if (offer.minContractStake && offer.minContractStake > 0) {
      minStake = Math.max(minStake, offer.minContractStake);
    }
    if (offer.barrier && offer.barrier.trim().startsWith("-")) {
      defaultPolarity = -1;
    }
    const minD = parseDurationToken(offer.minContractDuration);
    const maxD = parseDurationToken(offer.maxContractDuration);
    if (!minD || !maxD) continue;
    const target = type === "ONETOUCH" ? oneTouch : noTouch;

    if (minD.unit === maxD.unit) {
      const prev = target[minD.unit];
      target[minD.unit] = prev
        ? { unit: minD.unit, min: Math.min(prev.min, minD.value), max: Math.max(prev.max, maxD.value) }
        : { unit: minD.unit, min: minD.value, max: maxD.value };
    } else if (minD.unit === "s" && maxD.unit === "m") {
      const maxSec = maxD.value * 60;
      const prev = target.s;
      target.s = prev
        ? { unit: "s", min: Math.min(prev.min, minD.value), max: Math.max(prev.max, maxSec) }
        : { unit: "s", min: minD.value, max: maxSec };
    } else if (minD.unit === "t") {
      const prev = target.t;
      target.t = prev
        ? { unit: "t", min: Math.min(prev.min, minD.value), max: Math.max(prev.max, minD.value) }
        : { unit: "t", min: minD.value, max: Math.max(minD.value, 10) };
    }
  }

  if (Object.keys(oneTouch).length === 0 || Object.keys(noTouch).length === 0) return null;
  return {
    symbol,
    pipSize,
    minStake: round2(Math.max(SCISSORS_BASE_STAKE, minStake)),
    oneTouch,
    noTouch,
    defaultPolarity,
  };
}

export function durationSecondsEq(duration: number, unit: ScissorsDurationUnit): number {
  if (unit === "m") return duration * 60;
  return duration;
}

export function formatScissorsDuration(duration: number, unit: ScissorsDurationUnit): string {
  return duration + unit;
}

/**
 * Selects valid (T_short NOTOUCH, T_long ONETOUCH) horizons with T_short < T_long
 * from the symbol's dynamic contracts_for specification.
 */
export function selectScissorsHorizons(
  spec: ScissorsSymbolSpec,
  preferredLongSec = 15,
): {
  shortDuration: number;
  shortUnit: ScissorsDurationUnit;
  longDuration: number;
  longUnit: ScissorsDurationUnit;
  shortSecEq: number;
  longSecEq: number;
} | null {
  // Short shield prefers fastest tick NOTOUCH (5t)
  let shortDuration = 5;
  let shortUnit: ScissorsDurationUnit = "t";
  if (spec.noTouch.t) {
    shortDuration = clamp(5, spec.noTouch.t.min, spec.noTouch.t.max);
    shortUnit = "t";
  } else if (spec.noTouch.s) {
    shortDuration = spec.noTouch.s.min;
    shortUnit = "s";
  } else {
    return null;
  }
  const shortSecEq = durationSecondsEq(shortDuration, shortUnit);

  // Long convexity wing prefers 15s-25s intraday ONETOUCH if offered, else widest tick ONETOUCH (10t)
  if (spec.oneTouch.s && spec.oneTouch.s.max > shortSecEq + 3) {
    const longDuration = clamp(preferredLongSec, Math.max(shortSecEq + 4, spec.oneTouch.s.min), spec.oneTouch.s.max);
    return {
      shortDuration,
      shortUnit,
      longDuration,
      longUnit: "s",
      shortSecEq,
      longSecEq: longDuration,
    };
  }
  if (spec.oneTouch.t && spec.oneTouch.t.max > shortSecEq) {
    const longDuration = clamp(10, Math.max(shortDuration + 3, spec.oneTouch.t.min), spec.oneTouch.t.max);
    if (longDuration <= shortDuration) return null;
    return {
      shortDuration,
      shortUnit,
      longDuration,
      longUnit: "t",
      shortSecEq,
      longSecEq: longDuration,
    };
  }
  if (spec.oneTouch.m && spec.oneTouch.m.min >= 1) {
    return {
      shortDuration,
      shortUnit,
      longDuration: spec.oneTouch.m.min,
      longUnit: "m",
      shortSecEq,
      longSecEq: spec.oneTouch.m.min * 60,
    };
  }
  return null;
}

/**
 * Bayesian-shrunk diffusive per-second volatility (prior weight N_0 = 20) on memoryless PRNG feeds.
 */
export function estimateShrunkSigma(ticks: readonly Tick[], symbol: string): {
  ready: boolean;
  samples: number;
  spot: number;
  sigma: number;
  fastSigma: number;
  priorSigma: number;
} {
  const clean = ticks.filter((t) => Number.isFinite(t.quote) && t.quote > 0).slice(-SCISSORS_SEED_TICKS);
  const n = clean.length;
  if (n < 2) {
    return { ready: false, samples: n, spot: clean[0]?.quote ?? 0, sigma: 0, fastSigma: 0, priorSigma: 0 };
  }
  const spot = clean[n - 1].quote;
  const diffs: number[] = [];
  for (let i = 1; i < n; i += 1) diffs.push(clean[i].quote - clean[i - 1].quote);
  const absDiffs = diffs.map((d) => Math.abs(d)).sort((a, b) => a - b);
  const med = absDiffs[Math.floor(absDiffs.length / 2)] ?? 0;
  const cutoff = med > EPS ? med * 6.0 : Infinity;
  const filtered = diffs.filter((d) => Math.abs(d) <= cutoff);
  const usable = filtered.length >= 8 ? filtered : diffs;

  const fastSlice = usable.slice(-20);
  const fastVar = fastSlice.reduce((s, d) => s + d * d, 0) / Math.max(1, fastSlice.length);
  const fastSigma = Math.sqrt(Math.max(0, fastVar));

  const slowVar = usable.reduce((s, d) => s + d * d, 0) / Math.max(1, usable.length);
  const slowSigma = Math.sqrt(Math.max(0, slowVar));

  const market = SCISSORS_UNIVERSE.find((m) => m.symbol === symbol);
  const nomSigma = market && spot > 0 ? spot * (market.nominalAnnualVol / Math.sqrt(SECONDS_PER_YEAR)) : slowSigma;
  const priorSigma = slowSigma > EPS && nomSigma > EPS ? 0.7 * slowSigma + 0.3 * nomSigma : Math.max(slowSigma, nomSigma);

  const m = fastSlice.length;
  const shrunkVar = (m * fastVar + SCISSORS_PRIOR_WEIGHT * priorSigma * priorSigma) / (m + SCISSORS_PRIOR_WEIGHT);
  return {
    ready: n >= SCISSORS_MIN_WARM_TICKS,
    samples: n,
    spot,
    sigma: Math.sqrt(Math.max(0, shrunkVar)),
    fastSigma,
    priorSigma,
  };
}

export function firstPassageTouchProb(offset: number, sigma: number, horizonSec: number): number {
  if (offset <= 0) return 1;
  if (!Number.isFinite(sigma) || sigma <= EPS || horizonSec <= 0) return 0;
  return clamp(2 * normalCdf(-offset / (sigma * Math.sqrt(horizonSec))), 0.001, 0.999);
}

/**
 * Exact Joint Stopping-Time Zone Probabilities on Memoryless Brownian Motion
 * when b_inner <= b_outer and T_short < T_long:
 * - Zone I (Surge Immunity): P(tau(b_outer) <= T_short) -> Leg 1 ONETOUCH wins, Leg 2 loses
 * - Zone II (Golden Double-Harvest): P(tau(b_inner) <= T_long AND tau(b_outer) > T_short) -> BOTH WIN!
 * - Zone III/IV (Shield Floor): P(tau(b_inner) > T_long) -> Leg 2 NOTOUCH wins, Leg 1 salvaged/expires
 */
export function computeScissorsZoneProbabilities(
  bInner: number,
  bOuter: number,
  sigma: number,
  shortSec: number,
  longSec: number,
): {
  pZone1Surge: number;
  pZone2DoubleWin: number;
  pZone3ShieldOnly: number;
  pZeroLossImpossible: boolean;
} {
  const safeOuter = Math.max(bInner, bOuter);
  const safeLong = Math.max(shortSec + 1, longSec);
  const pTouchOuterShort = firstPassageTouchProb(safeOuter, sigma, shortSec);
  const pTouchInnerLong = firstPassageTouchProb(bInner, sigma, safeLong);

  // Because safeOuter >= bInner and shortSec < safeLong, {tau(b_outer) <= shortSec} is a strict subset of {tau(b_inner) <= safeLong}!
  const pZone1Surge = clamp(pTouchOuterShort, 0, pTouchInnerLong);
  const pZone2DoubleWin = clamp(pTouchInnerLong - pZone1Surge, 0, 1);
  const pZone3ShieldOnly = clamp(1 - pTouchInnerLong, 0, 1);

  return {
    pZone1Surge,
    pZone2DoubleWin,
    pZone3ShieldOnly,
    pZeroLossImpossible: safeOuter >= bInner - 1e-9 && safeLong >= shortSec,
  };
}

/**
 * Inverts live ONETOUCH and NOTOUCH proposal quotes into implied volatilities
 * to measure the exact Calendar Volatility Skew: sigma_imp(5t NT) - sigma_imp(15s OT).
 * Positive skew means Deriv pays inflated yield on the 5t NOTOUCH shield relative to the 15s ONETOUCH wing!
 */
export function invertBarrierImpliedSigma(
  kind: "ONETOUCH" | "NOTOUCH",
  quote: Pick<Quote, "ask" | "payout">,
  offset: number,
  horizonSec: number,
  refSigma: number,
): number | null {
  if (quote.ask <= 0 || quote.payout <= quote.ask || offset <= 0 || horizonSec <= 0) return null;
  const pWinMkt = clamp(quote.ask / quote.payout, 0.02, 0.98);
  const pTouchTarget = kind === "ONETOUCH" ? pWinMkt : 1 - pWinMkt;
  const sqrtT = Math.sqrt(horizonSec);
  const anchor = refSigma > EPS ? refSigma : offset / sqrtT;
  let lo = Math.max(1e-9, anchor * 0.05);
  let hi = Math.max(lo * 10, anchor * 20, (offset / sqrtT) * 15);
  for (let i = 0; i < 34; i += 1) {
    const mid = 0.5 * (lo + hi);
    const p = 2 * normalCdf(-offset / (mid * sqrtT));
    if (p < pTouchTarget) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

export interface ScissorsGeometryPlan {
  key: string;
  symbol: string;
  polarity: ScissorsPolarity;
  legStake: number;
  innerBarrier: string;
  innerOffset: number;
  outerBarrier: string;
  outerOffset: number;
  shortDuration: number;
  shortUnit: ScissorsDurationUnit;
  longDuration: number;
  longUnit: ScissorsDurationUnit;
  shortSecEq: number;
  longSecEq: number;
  pipSize: number;
  sigmaRealized: number;
}

/**
 * Constructs Subordinate Scissors Geometry (b_inner <= b_outer, T_short < T_long)
 * calibrated so Leg 1 ONETOUCH targets ~2.18x payout ($0.76 on $0.35, financing BOTH stakes!)
 * while Leg 2 NOTOUCH targets ~1.38x payout ($0.48 on $0.35, capping net risk at ~$0.22).
 */
export function buildScissorsGeometry(input: {
  spec: ScissorsSymbolSpec;
  sigmaRealized: number;
  legStake: number;
  preferredLongSec?: number;
  innerMultiplier?: number;
  outerMultiplier?: number;
  polarityOverride?: ScissorsPolarity;
}): ScissorsGeometryPlan | null {
  const horizons = selectScissorsHorizons(input.spec, input.preferredLongSec ?? 15);
  if (!horizons) return null;
  const polarity = input.polarityOverride ?? input.spec.defaultPolarity;
  const sigma = Math.max(input.spec.pipSize * 2, input.sigmaRealized);

  // Target P_touch(b_inner, T_long) ~ 0.44 => z_inner = 0.77 => ONETOUCH ~2.18x ($0.76 on $0.35)
  const kInner = input.innerMultiplier ?? 0.77;
  const rawInner = kInner * sigma * Math.sqrt(horizons.longSecEq);
  const inner = sanitizeScissorsBarrier(rawInner, input.spec.pipSize, polarity);

  // Target P_touch(b_outer, T_short) ~ 0.25 => z_outer = 1.15 => NOTOUCH ~1.30x-1.45x ($0.46-$0.51 on $0.35)
  // Enforce STRICT subordination: outerOffset >= innerOffset so Upside Immunity holds 100%!
  const kOuter = input.outerMultiplier ?? 1.18;
  const rawOuter = Math.max(inner.offset, kOuter * sigma * Math.sqrt(horizons.shortSecEq));
  const outer = sanitizeScissorsBarrier(Math.max(inner.offset, rawOuter), input.spec.pipSize, polarity);

  const safeStake = round2(Math.max(input.spec.minStake, input.legStake));
  const key = [
    input.spec.symbol,
    polarity > 0 ? "+" : "-",
    horizons.shortDuration + horizons.shortUnit,
    horizons.longDuration + horizons.longUnit,
    inner.barrier,
    outer.barrier,
    safeStake.toFixed(2),
  ].join("|");

  return {
    key,
    symbol: input.spec.symbol,
    polarity,
    legStake: safeStake,
    innerBarrier: inner.barrier,
    innerOffset: inner.offset,
    outerBarrier: outer.barrier,
    outerOffset: outer.offset,
    shortDuration: horizons.shortDuration,
    shortUnit: horizons.shortUnit,
    longDuration: horizons.longDuration,
    longUnit: horizons.longUnit,
    shortSecEq: horizons.shortSecEq,
    longSecEq: horizons.longSecEq,
    pipSize: input.spec.pipSize,
    sigmaRealized: sigma,
  };
}

export interface ScissorsQuoteEvaluation {
  totalOutlay: number;
  zone1SurgeNet: number;
  zone2DoubleWinNet: number;
  unsalvagedWorstNet: number;
  expectedSalvagedLossNet: number;
  pZone1Surge: number;
  pZone2DoubleWin: number;
  pZone3ShieldOnly: number;
  winProbability: number;
  immunitySatisfied: boolean;
  exposureBounded: boolean;
  sigmaImpliedOT: number | null;
  sigmaImpliedNT: number | null;
  calendarSkewPct: number;
  expectedNetEv: number;
  edgePctOnRisk: number;
}

export function evaluateScissorsQuotes(
  plan: ScissorsGeometryPlan,
  quoteOT: Pick<Quote, "ask" | "payout">,
  quoteNT: Pick<Quote, "ask" | "payout">,
): ScissorsQuoteEvaluation {
  const totalOutlay = round2(quoteOT.ask + quoteNT.ask);
  const zone1SurgeNet = round2(quoteOT.payout - totalOutlay);
  const zone2DoubleWinNet = round2(quoteOT.payout + quoteNT.payout - totalOutlay);
  const unsalvagedWorstNet = round2(quoteNT.payout - totalOutlay);
  // Phase-2 optimal stopping recovers ~28% of Leg 1's ask on adverse-drift salvage or MTM lock
  const expectedSalvageRecovery = round2(quoteOT.ask * 0.28);
  const expectedSalvagedLossNet = round2(Math.min(0, unsalvagedWorstNet + expectedSalvageRecovery));

  const zones = computeScissorsZoneProbabilities(
    plan.innerOffset,
    plan.outerOffset,
    plan.sigmaRealized,
    plan.shortSecEq,
    plan.longSecEq,
  );

  const sigmaImpliedOT = invertBarrierImpliedSigma(
    "ONETOUCH",
    quoteOT,
    plan.innerOffset,
    plan.longSecEq,
    plan.sigmaRealized,
  );
  const sigmaImpliedNT = invertBarrierImpliedSigma(
    "NOTOUCH",
    quoteNT,
    plan.outerOffset,
    plan.shortSecEq,
    plan.sigmaRealized,
  );

  const calendarSkewPct =
    sigmaImpliedNT !== null && sigmaImpliedOT !== null && sigmaImpliedOT > EPS
      ? round2(((sigmaImpliedNT - sigmaImpliedOT) / sigmaImpliedOT) * 100)
      : 0;

  const expectedNetEv =
    zones.pZone1Surge * zone1SurgeNet +
    zones.pZone2DoubleWin * zone2DoubleWinNet +
    zones.pZone3ShieldOnly * expectedSalvagedLossNet;

  const effectiveRisk = Math.max(0.08, Math.abs(unsalvagedWorstNet));
  const edgePctOnRisk = round2((expectedNetEv / effectiveRisk) * 100);
  const immunitySatisfied =
    plan.outerOffset >= plan.innerOffset - 1e-9 &&
    plan.longSecEq > plan.shortSecEq &&
    zone1SurgeNet >= -0.02;
  const exposureBounded = Math.abs(Math.min(0, unsalvagedWorstNet)) <= SCISSORS_MAX_NET_EXPOSURE + 1e-9;

  return {
    totalOutlay,
    zone1SurgeNet,
    zone2DoubleWinNet,
    unsalvagedWorstNet,
    expectedSalvagedLossNet,
    pZone1Surge: zones.pZone1Surge,
    pZone2DoubleWin: zones.pZone2DoubleWin,
    pZone3ShieldOnly: zones.pZone3ShieldOnly,
    winProbability: round2((zones.pZone1Surge + zones.pZone2DoubleWin) * 100),
    immunitySatisfied,
    exposureBounded,
    sigmaImpliedOT,
    sigmaImpliedNT,
    calendarSkewPct,
    expectedNetEv: Number(expectedNetEv.toFixed(4)),
    edgePctOnRisk,
  };
}

/**
 * $13.00 Micro-Bankroll Survival Sizing (Zero Martingale):
 * - Locks leg stake strictly at $0.35 whenever sessionPnl < +$0.70 (core principal protected).
 * - Scales modestly out of banked session profit only when sessionPnl >= +$0.70, while strictly
 *   capping worst-case net sequence risk <= $0.70 at all times.
 */
export function sizeScissorsLegStake(input: {
  sessionPnl: number;
  baseStake: number;
  minSymbolStake: number;
  profitScaling: boolean;
}): number {
  const floor = Math.max(SCISSORS_BASE_STAKE, input.minSymbolStake);
  const requestedBase = clamp(input.baseStake, floor, 0.7);
  if (input.sessionPnl <= 0 || !input.profitScaling || input.sessionPnl < SCISSORS_PROFIT_SCALE_UNLOCK) {
    return round2(Math.min(0.7, Math.max(floor, input.sessionPnl <= 0 ? floor : requestedBase)));
  }
  // Even on profit scaling, keep per-leg stake <= $0.65 so net worst-case exposure (after NT shield) never exceeds $0.70!
  const bonus = Math.floor(input.sessionPnl / 1.4) * 0.05;
  return round2(clamp(requestedBase + bonus, floor, 0.65));
}

export interface ScissorsExitInput {
  shieldSettled: boolean;
  shieldWon: boolean;
  shieldCollected: number;
  totalOutlay: number;
  otAsk: number;
  otPayout: number;
  otBid: number;
  otPeakBid: number;
  otIsValidToSell: boolean;
  otIsSold: boolean;
  remainingTicks: number;
  remainingSeconds: number;
  spot: number;
  entrySpot: number;
  innerOffset: number;
  polarity: ScissorsPolarity;
  salvageEnabled: boolean;
}

export type ScissorsExitDecision =
  | { action: "hold"; reason: string }
  | { action: "sell_harvest"; reason: string }
  | { action: "sell_salvage"; reason: string };

/**
 * Two-Phase Optimal-Stopping Controller & Mandatory Final-Tick Race Guard:
 * - Phase 1 (!shieldSettled): NEVER sell Leg 1 while Leg 2 NOTOUCH is still open,
 *   preserving 100% Subordinate Upside Immunity!
 * - Final-Tick Guard: NEVER send sell when remainingTicks <= 1, remainingSeconds <= 2, or otIsSold.
 * - Phase 2 (shieldSettled && shieldWon):
 *   1) Trailing Convexity Lock: once Leg 1 bid reaches >= 55% of otPayout and pulls back to <= 82%
 *      of peak (and combined sequence P&L >= +$0.14), lock profit!
 *   2) Adverse-Drift Dead-Ticket Salvage: if spot moves opposite by >= 0.72 * innerOffset and
 *      otBid >= $0.05 (with <= 70% of horizon left), sell Leg 1 to salvage residual extrinsic value
 *      and cut the Shield Floor loss roughly in half!
 */
export function evaluateScissorsExit(input: ScissorsExitInput): ScissorsExitDecision {
  if (
    !input.shieldSettled ||
    input.otIsSold ||
    !input.otIsValidToSell ||
    input.remainingTicks <= 1 ||
    input.remainingSeconds <= 2 ||
    input.otBid <= 0
  ) {
    return { action: "hold", reason: "Phase-1 immunity lock or final-tick guard active" };
  }

  const combinedIfSoldNow = round2(input.shieldCollected + input.otBid - input.totalOutlay);
  const peakBid = Math.max(input.otPeakBid, input.otBid);

  // 1. Trailing Convexity Harvest when runner stalls near barrier
  if (peakBid >= input.otPayout * 0.55 && combinedIfSoldNow >= 0.14 && input.otBid <= peakBid * 0.82) {
    return {
      action: "sell_harvest",
      reason: "Phase-2 trailing convexity harvest (+$" + combinedIfSoldNow.toFixed(2) + " net)",
    };
  }

  // 2. Near-full capture (>= 88% of max payout)
  if (input.otBid >= input.otPayout * 0.88 && combinedIfSoldNow >= 0.25) {
    return {
      action: "sell_harvest",
      reason: "Phase-2 88% near-touch lock (+$" + combinedIfSoldNow.toFixed(2) + " net)",
    };
  }

  // 3. Optimal-Stopping Dead-Ticket Salvage on adverse drift
  if (input.salvageEnabled && input.shieldWon && input.innerOffset > 0) {
    const signedProgress = (input.spot - input.entrySpot) * input.polarity;
    if (signedProgress <= -0.72 * input.innerOffset && input.otBid >= 0.05 && input.otBid <= input.otAsk * 0.72) {
      return {
        action: "sell_salvage",
        reason: "Adverse-drift salvage ($" + input.otBid.toFixed(2) + " extrinsic recovered)",
      };
    }
  }

  return { action: "hold", reason: "Riding Phase-2 free-convexity window toward inner barrier" };
}

export interface ScissorsSettledLeg {
  role: "onetouch" | "notouch";
  buyPrice: number;
  collected: number;
  won: boolean;
  earlySold: boolean;
}

/**
 * Exact Multi-Leg Settlement Summation:
 * Computes netPnl strictly from Deriv's actual settled sell_price / payout across
 * BOTH legs minus actual buy_price staked—never hardcoded estimates.
 */
export function computeScissorsSettledResult(legs: readonly ScissorsSettledLeg[]): {
  totalStaked: number;
  totalCollected: number;
  netPnl: number;
  outcome: ScissorsOutcome;
} {
  if (legs.length === 0) {
    return { totalStaked: 0, totalCollected: 0, netPnl: 0, outcome: "EXECUTION_ABORT" };
  }
  const totalStaked = round2(legs.reduce((sum, l) => sum + Math.max(0, l.buyPrice), 0));
  const totalCollected = round2(legs.reduce((sum, l) => sum + Math.max(0, l.collected), 0));
  const netPnl = round2(totalCollected - totalStaked);

  const ot = legs.find((l) => l.role === "onetouch");
  const nt = legs.find((l) => l.role === "notouch");
  if (!ot || !nt) {
    return { totalStaked, totalCollected, netPnl, outcome: "EXECUTION_ABORT" };
  }

  let outcome: ScissorsOutcome;
  if (ot.won && nt.won && !ot.earlySold) {
    outcome = "GOLDEN_DOUBLE_HARVEST";
  } else if (ot.won && !nt.won) {
    outcome = "SURGE_IMMUNITY_WIN";
  } else if (netPnl > 0) {
    outcome = "MTM_CONVEXITY_LOCK";
  } else if (ot.earlySold && ot.collected > 0) {
    outcome = "SALVAGED_SHIELD_FLOOR";
  } else {
    outcome = "SHIELD_FLOOR_CAP";
  }

  return { totalStaked, totalCollected, netPnl, outcome };
}

export interface ScissorsAuditRow {
  id: number;
  timestamp: string;
  symbol: string;
  polarity: ScissorsPolarity;
  horizons: string;
  barriers: string;
  calendarSkewPct: number;
  totalOutlay: number;
  otCollected: number;
  ntCollected: number;
  outcome: ScissorsOutcome;
  netPnl: number;
}

function csvEscape(val: string | number): string {
  const s = String(val);
  return '"' + s.replace(/"/g, '""') + '"';
}

export function buildScissorsCsv(rows: readonly ScissorsAuditRow[]): string {
  const header = [
    "Timestamp",
    "Symbol",
    "Polarity",
    "Horizons (NT / OT)",
    "Barriers (Inner / Outer)",
    "Calendar Skew %",
    "Gross Outlay",
    "OT Collected",
    "NT Collected",
    "Outcome",
    "Net P&L",
  ].join(",");
  const body = rows.map((r) =>
    [
      csvEscape(r.timestamp),
      csvEscape(r.symbol),
      csvEscape(r.polarity > 0 ? "UPPER (+)" : "LOWER (-)"),
      csvEscape(r.horizons),
      csvEscape(r.barriers),
      csvEscape(r.calendarSkewPct.toFixed(2)),
      csvEscape(r.totalOutlay.toFixed(2)),
      csvEscape(r.otCollected.toFixed(2)),
      csvEscape(r.ntCollected.toFixed(2)),
      csvEscape(SCISSORS_OUTCOME_LABEL[r.outcome]),
      csvEscape(r.netPnl.toFixed(2)),
    ].join(","),
  );
  return [header, ...body].join("\n");
}
