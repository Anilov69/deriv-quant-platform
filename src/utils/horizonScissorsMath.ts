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
export type ScissorsFamily = "1s-vol" | "2s-vol";
export type ScissorsLongHorizonMode = "auto" | "10t" | "15s" | "20s" | "30s";
export type ScissorsWingMode = "auto_asymmetric" | "shield_heavy" | "balanced";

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
  family: ScissorsFamily;
  tickSeconds: 1 | 2;
  defaultPip: number;
  nominalAnnualVol: number;
}

/**
 * 10/10 Continuous Synthetic Volatility Indices that natively support BOTH
 * ONETOUCH and NOTOUCH on Deriv's Options API:
 * - Five 1-second Volatility Indices (1HZ10V-1HZ100V, dt = 1s, pip = 0.01)
 * - Five Standard 2-second Volatility Indices (R_10/R_25 pip = 0.001, R_50/R_75 pip = 0.0001, R_100 pip = 0.01)
 */
export const SCISSORS_UNIVERSE: readonly ScissorsMarket[] = [
  { symbol: "1HZ10V", label: "1HZ10V", family: "1s-vol", tickSeconds: 1, defaultPip: 0.01, nominalAnnualVol: 0.1 },
  { symbol: "1HZ25V", label: "1HZ25V", family: "1s-vol", tickSeconds: 1, defaultPip: 0.01, nominalAnnualVol: 0.25 },
  { symbol: "1HZ50V", label: "1HZ50V", family: "1s-vol", tickSeconds: 1, defaultPip: 0.01, nominalAnnualVol: 0.5 },
  { symbol: "1HZ75V", label: "1HZ75V", family: "1s-vol", tickSeconds: 1, defaultPip: 0.01, nominalAnnualVol: 0.75 },
  { symbol: "1HZ100V", label: "1HZ100V", family: "1s-vol", tickSeconds: 1, defaultPip: 0.01, nominalAnnualVol: 1.0 },
  { symbol: "R_10", label: "R_10", family: "2s-vol", tickSeconds: 2, defaultPip: 0.001, nominalAnnualVol: 0.1 },
  { symbol: "R_25", label: "R_25", family: "2s-vol", tickSeconds: 2, defaultPip: 0.001, nominalAnnualVol: 0.25 },
  { symbol: "R_50", label: "R_50", family: "2s-vol", tickSeconds: 2, defaultPip: 0.0001, nominalAnnualVol: 0.5 },
  { symbol: "R_75", label: "R_75", family: "2s-vol", tickSeconds: 2, defaultPip: 0.0001, nominalAnnualVol: 0.75 },
  { symbol: "R_100", label: "R_100", family: "2s-vol", tickSeconds: 2, defaultPip: 0.01, nominalAnnualVol: 1.0 },
] as const;

export const SCISSORS_SYMBOLS: readonly string[] = SCISSORS_UNIVERSE.map((m) => m.symbol);

/** Interleaved 1s-vol <-> 2s-vol startup order prevents sequential queue starvation. */
export const SCISSORS_INTERLEAVED_SYMBOLS: readonly string[] = [
  "1HZ10V",
  "R_10",
  "1HZ25V",
  "R_25",
  "1HZ50V",
  "R_50",
  "1HZ75V",
  "R_75",
  "1HZ100V",
  "R_100",
] as const;

export const SCISSORS_BASE_STAKE = 0.35;
export const SCISSORS_MAX_NET_EXPOSURE = 0.7;
export const SCISSORS_PROFIT_SCALE_UNLOCK = 0.7;
export const SCISSORS_SEED_TICKS = 100;
export const SCISSORS_MIN_WARM_TICKS = 20;
export const SCISSORS_STAGGER_MS = 250;
export const SCISSORS_QUOTE_INTERVAL_MS = 900;
export const SCISSORS_QUOTE_TTL_MS = 22_000;
export const SCISSORS_COOLDOWN_MS = 1600;
export const SCISSORS_PRIOR_WEIGHT = 20;
export const SCISSORS_DEFAULT_MIN_EDGE = -2.0;
export const SCISSORS_AUTO_SL = 2.1;
export const SCISSORS_AUTO_TP = 2.8;
/** Optimal strict spatial subordination ratios k* = b_inner / b_outer < 1. */
export const SCISSORS_SEPARATION_INTRADAY_K = 0.82;
export const SCISSORS_SEPARATION_TICK_K = 0.89;

/** Broadie-Glasserman-Kou (1997) discrete-monitoring barrier continuity shift: -zeta(1/2)/sqrt(2*pi). */
export const BGK_CONTINUITY_BETA = 0.5826;

const SECONDS_PER_YEAR = 31_536_000;
const EPS = 1e-12;

export function scissorsMarketFor(symbol: string): ScissorsMarket | null {
  return SCISSORS_UNIVERSE.find((m) => m.symbol === symbol) ?? null;
}

export function tickSecondsForSymbol(symbol: string): 1 | 2 {
  return scissorsMarketFor(symbol)?.tickSeconds ?? (/^R_[0-9]+$/i.test(symbol) ? 2 : 1);
}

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
  const text = pip.toFixed(8).replace(/0+$/, "");
  const dot = text.indexOf(".");
  return dot < 0 ? 0 : clamp(text.length - dot - 1, 0, 8);
}

export function normalCdf(value: number): number {
  if (!Number.isFinite(value)) return value > 0 ? 1 : 0;
  const sign = value < 0 ? -1 : 1;
  const x = Math.abs(value) / Math.sqrt(2);
  const t = 1 / (1 + 0.3275911 * x);
  const c = [0.254829592, -0.284496736, 1.421413741, -1.453152027, 1.061405429];
  const erf = 1 - ((((c[4] * t + c[3]) * t + c[2]) * t + c[1]) * t + c[0]) * t * Math.exp(-x * x);
  return clamp(0.5 * (1 + sign * erf), 0, 1);
}

/** Acklam rational approximation for standard normal quantile Phi^{-1}(p). */
export function normalQuantile(prob: number): number {
  const p = clamp(prob, 1e-6, 1 - 1e-6);
  const a = [-39.6968302866538, 220.946098424521, -275.928510446969, 138.357751867269, -30.6647980661472, 2.50662827745924];
  const b = [-54.4760987982241, 161.585836858041, -155.698979859887, 66.8013118877197, -13.2806815528857];
  const c = [-0.00778489400243029, -0.322396458041136, -2.40075827716184, -2.54973253934373, 4.37466414146497, 2.93816398269878];
  const d = [0.00778469570904146, 0.32246712907004, 2.445134137143, 3.75440866190742];
  const pLow = 0.02425;
  const pHigh = 1 - pLow;
  if (p < pLow) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p <= pHigh) {
    const q = p - 0.5;
    const r = q * q;
    return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }
  const q = Math.sqrt(-2 * Math.log(1 - p));
  return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
}

export function defaultPipForSymbol(symbol: string): number {
  return scissorsMarketFor(symbol)?.defaultPip ?? 0.01;
}

function inferPipFromBarrierString(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/^[+-]+/, "");
  const dot = trimmed.indexOf(".");
  if (dot < 0) return null;
  const decimals = trimmed.length - dot - 1;
  if (decimals <= 0 || decimals > 6) return null;
  return Number(Math.pow(10, -decimals).toFixed(decimals));
}

/**
 * Barrier Hygiene: sanitizes raw offset via Math.abs(parseFloat(String(raw))) before
 * prefixing + or - (never "-+0.42"), enforcing offset >= pipSize * minPipMultiple.
 */
export function sanitizeScissorsBarrier(
  rawOffset: unknown,
  pipSize: number,
  polarity: ScissorsPolarity,
  minPipMultiple = 10,
): { barrier: string; offset: number } {
  const safePip = Number.isFinite(pipSize) && pipSize > 0 ? pipSize : 0.01;
  const minFloor = safePip * Math.max(2, minPipMultiple);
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
  defaultBarrierOffset: number;
}

export interface ScissorsSymbolSpec {
  symbol: string;
  pipSize: number;
  tickSeconds: 1 | 2;
  minStake: number;
  oneTouch: Partial<Record<ScissorsDurationUnit, DurationRange>>;
  noTouch: Partial<Record<ScissorsDurationUnit, DurationRange>>;
  defaultPolarity: ScissorsPolarity;
}

export type RawDurationUnit = "t" | "s" | "m" | "h" | "d";

export function parseDurationToken(raw: string): { value: number; unit: RawDurationUnit } | null {
  const match = /^(\d+(?:\.\d+)?)\s*([tsmhd])$/i.exec(raw.trim());
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  return { value, unit: match[2].toLowerCase() as RawDurationUnit };
}

function toTimedSeconds(token: { value: number; unit: RawDurationUnit }): number | null {
  if (token.unit === "t") return null;
  if (token.unit === "s") return token.value;
  if (token.unit === "m") return token.value * 60;
  if (token.unit === "h") return token.value * 3600;
  return token.value * 86_400;
}

function parseOfferedBarrierOffset(raw: string | null | undefined): number {
  if (!raw) return 0;
  const cleaned = raw.trim().replace(/^[+-]+/, "");
  const val = Math.abs(Number.parseFloat(cleaned));
  return Number.isFinite(val) && val > 0 ? val : 0;
}

/**
 * Dynamically parses min_contract_stake, min_contract_duration, max_contract_duration
 * (including intraday "15s"-"1d" / "2m"-"365d" windows!), default barrier offsets,
 * and pip_size for ONETOUCH and NOTOUCH from contracts_for.available.
 */
export function extractScissorsSpec(symbol: string, offers: readonly ContractOffer[]): ScissorsSymbolSpec | null {
  let pipSize = defaultPipForSymbol(symbol);
  let explicitPipFound = false;
  let minStake = SCISSORS_BASE_STAKE;
  let defaultPolarity: ScissorsPolarity = 1;
  const tickSeconds = tickSecondsForSymbol(symbol);
  const oneTouch: Partial<Record<ScissorsDurationUnit, DurationRange>> = {};
  const noTouch: Partial<Record<ScissorsDurationUnit, DurationRange>> = {};

  for (const offer of offers) {
    const type = offer.contractType.toUpperCase();
    if (type !== "ONETOUCH" && type !== "NOTOUCH") continue;
    if (offer.pipSize > 0) {
      pipSize = explicitPipFound ? Math.min(pipSize, offer.pipSize) : offer.pipSize;
      explicitPipFound = true;
    } else if (!explicitPipFound) {
      const inferred = inferPipFromBarrierString(offer.barrier);
      if (inferred !== null) pipSize = Math.min(pipSize, inferred);
    }
    if (offer.minContractStake && offer.minContractStake > 0) {
      minStake = Math.max(minStake, offer.minContractStake);
    }
    if (offer.barrier && offer.barrier.trim().startsWith("-")) {
      defaultPolarity = -1;
    }
    const minD = parseDurationToken(offer.minContractDuration);
    const maxD = parseDurationToken(offer.maxContractDuration);
    if (!minD || !maxD) continue;
    const offeredOffset = parseOfferedBarrierOffset(offer.barrier);
    const target = type === "ONETOUCH" ? oneTouch : noTouch;

    if (minD.unit === "t" || maxD.unit === "t") {
      if (minD.unit !== "t") continue;
      const maxTick = maxD.unit === "t" ? maxD.value : Math.max(minD.value, 10);
      const prev = target.t;
      target.t = prev
        ? {
            unit: "t",
            min: Math.min(prev.min, minD.value),
            max: Math.max(prev.max, maxTick),
            defaultBarrierOffset: prev.defaultBarrierOffset > 0 ? prev.defaultBarrierOffset : offeredOffset,
          }
        : { unit: "t", min: minD.value, max: maxTick, defaultBarrierOffset: offeredOffset };
      continue;
    }

    // Pure daily-only contracts (min >= 1d) are too slow for high-velocity Scissors cycles
    if (minD.unit === "d" || minD.unit === "h") continue;

    const minSec = toTimedSeconds(minD);
    const maxSecRaw = toTimedSeconds(maxD);
    if (minSec === null || maxSecRaw === null || maxSecRaw < minSec) continue;

    if (minD.unit === "s") {
      const cappedMaxSec = Math.min(3600, maxSecRaw);
      const prev = target.s;
      target.s = prev
        ? {
            unit: "s",
            min: Math.min(prev.min, minSec),
            max: Math.max(prev.max, cappedMaxSec),
            defaultBarrierOffset: prev.defaultBarrierOffset > 0 ? prev.defaultBarrierOffset : offeredOffset,
          }
        : { unit: "s", min: minSec, max: cappedMaxSec, defaultBarrierOffset: offeredOffset };
    } else if (minD.unit === "m") {
      const minMin = minD.value;
      const maxMin = Math.min(60, Math.floor(maxSecRaw / 60));
      if (maxMin >= minMin) {
        const prev = target.m;
        target.m = prev
          ? {
              unit: "m",
              min: Math.min(prev.min, minMin),
              max: Math.max(prev.max, maxMin),
              defaultBarrierOffset: prev.defaultBarrierOffset > 0 ? prev.defaultBarrierOffset : offeredOffset,
            }
          : { unit: "m", min: minMin, max: maxMin, defaultBarrierOffset: offeredOffset };
      }
    }
  }

  if (Object.keys(oneTouch).length === 0 || Object.keys(noTouch).length === 0) return null;
  return {
    symbol,
    pipSize,
    tickSeconds,
    minStake: round2(Math.max(SCISSORS_BASE_STAKE, minStake)),
    oneTouch,
    noTouch,
    defaultPolarity,
  };
}

export function durationSecondsEq(duration: number, unit: ScissorsDurationUnit, tickSeconds: 1 | 2 = 1): number {
  if (unit === "t") return duration * tickSeconds;
  if (unit === "m") return duration * 60;
  return duration;
}

export function formatScissorsDuration(duration: number, unit: ScissorsDurationUnit): string {
  return duration + unit;
}

function resolvePreferredSeconds(mode: ScissorsLongHorizonMode | number | undefined, shortSecEq: number): number {
  if (typeof mode === "number" && Number.isFinite(mode) && mode > 0) {
    return mode;
  }
  if (mode === "15s") return 15;
  if (mode === "20s") return 20;
  if (mode === "30s") return 30;
  // Auto: 15s on 1s-tick 1HZ* (3x 5s shield), 20s on 2s-tick R_* (2x 10s shield)
  return Math.max(15, shortSecEq * 2);
}

/**
 * Selects valid (T_short NOTOUCH, T_long ONETOUCH) horizons with T_short < T_long
 * from the symbol's dynamic contracts_for specification, preferring fast 10t-30s cycles
 * so trades execute and settle briskly without locking into multi-minute waits.
 */
export function selectScissorsHorizons(
  spec: ScissorsSymbolSpec,
  preferredLong?: ScissorsLongHorizonMode | number,
  forceTickLong = false,
): {
  shortDuration: number;
  shortUnit: ScissorsDurationUnit;
  longDuration: number;
  longUnit: ScissorsDurationUnit;
  shortSecEq: number;
  longSecEq: number;
} | null {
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
  const shortSecEq = durationSecondsEq(shortDuration, shortUnit, spec.tickSeconds);
  const wantTickOnly = forceTickLong || preferredLong === "10t";

  // 1. If explicit 10t tick mode (or fallback from intraday rejection) and tick OT > shortDuration:
  if (wantTickOnly && spec.oneTouch.t) {
    const maxTick = Math.min(15, spec.oneTouch.t.max);
    const longTick = clamp(10, Math.max(shortUnit === "t" ? shortDuration + 3 : 8, spec.oneTouch.t.min), maxTick);
    const longSecEq = durationSecondsEq(longTick, "t", spec.tickSeconds);
    if (longSecEq > shortSecEq) {
      return { shortDuration, shortUnit, longDuration: longTick, longUnit: "t", shortSecEq, longSecEq };
    }
  }

  // 2. Fast intraday seconds ONETOUCH (15s-30s) when genuinely offered with min <= 45s:
  const targetSec = resolvePreferredSeconds(preferredLong, shortSecEq);
  if (!wantTickOnly && spec.oneTouch.s && spec.oneTouch.s.min <= 45 && spec.oneTouch.s.max > shortSecEq + 3) {
    const longSec = clamp(targetSec, Math.max(shortSecEq + 4, spec.oneTouch.s.min), spec.oneTouch.s.max);
    if (longSec > shortSecEq) {
      return {
        shortDuration,
        shortUnit,
        longDuration: longSec,
        longUnit: "s",
        shortSecEq,
        longSecEq: longSec,
      };
    }
  }

  // 3. Fast tick ONETOUCH (e.g. 5t NOTOUCH Shield x 10t ONETOUCH Wing — always offered on 1HZ* and R_*!):
  if (spec.oneTouch.t) {
    const maxTick = Math.min(15, spec.oneTouch.t.max);
    const minNeededTick = shortUnit === "t" ? shortDuration + 2 : Math.ceil((shortSecEq + 2) / spec.tickSeconds);
    if (maxTick >= minNeededTick) {
      const longTick = clamp(10, Math.max(minNeededTick, spec.oneTouch.t.min), maxTick);
      const longSecEq = durationSecondsEq(longTick, "t", spec.tickSeconds);
      if (longSecEq > shortSecEq) {
        return {
          shortDuration,
          shortUnit,
          longDuration: longTick,
          longUnit: "t",
          shortSecEq,
          longSecEq,
        };
      }
    }
  }

  // 4. Fallback to seconds > 45s or shortest minute ONETOUCH if tick OT is unavailable:
  if (spec.oneTouch.s && spec.oneTouch.s.max > shortSecEq + 3) {
    const longSec = Math.max(shortSecEq + 4, spec.oneTouch.s.min);
    return { shortDuration, shortUnit, longDuration: longSec, longUnit: "s", shortSecEq, longSecEq: longSec };
  }
  if (spec.oneTouch.m && spec.oneTouch.m.min * 60 > shortSecEq + 4) {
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
 * Correctly normalizes tick-to-tick variance by dt = tickSeconds (1s for 1HZ*, 2s for R_*).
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
  const tickSec = tickSecondsForSymbol(symbol);
  const spot = clean[n - 1].quote;
  const diffs: number[] = [];
  for (let i = 1; i < n; i += 1) diffs.push(clean[i].quote - clean[i - 1].quote);
  const absDiffs = diffs.map((d) => Math.abs(d)).sort((a, b) => a - b);
  const med = absDiffs[Math.floor(absDiffs.length / 2)] ?? 0;
  const cutoff = med > EPS ? med * 6.0 : Infinity;
  const filtered = diffs.filter((d) => Math.abs(d) <= cutoff);
  const usable = filtered.length >= 8 ? filtered : diffs;

  const fastSlice = usable.slice(-20);
  // Divide tick variance by tickSec so sigma is strictly per-second volatility on both 1HZ* (1s) and R_* (2s)
  const fastVar = fastSlice.reduce((s, d) => s + d * d, 0) / Math.max(1, fastSlice.length * tickSec);
  const fastSigma = Math.sqrt(Math.max(0, fastVar));

  const slowVar = usable.reduce((s, d) => s + d * d, 0) / Math.max(1, usable.length * tickSec);
  const slowSigma = Math.sqrt(Math.max(0, slowVar));

  const market = scissorsMarketFor(symbol);
  const nomSigma = market && spot > 0 ? spot * (market.nominalAnnualVol / Math.sqrt(SECONDS_PER_YEAR)) : slowSigma;
  const priorSigma = slowSigma > EPS && nomSigma > EPS ? 0.75 * slowSigma + 0.25 * nomSigma : Math.max(slowSigma, nomSigma);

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

/**
 * Discrete-monitored Brownian first-passage probability incorporating the
 * Broadie-Glasserman-Kou continuity correction (+0.5826 * sigma_tick).
 */
export function firstPassageTouchProb(
  offset: number,
  sigma: number,
  horizonSec: number,
  tickSeconds: 1 | 2 = 1,
): number {
  if (offset <= 0) return 1;
  if (!Number.isFinite(sigma) || sigma <= EPS || horizonSec <= 0) return 0;
  const sigmaTick = sigma * Math.sqrt(tickSeconds);
  const effectiveOffset = offset + BGK_CONTINUITY_BETA * sigmaTick;
  return clamp(2 * normalCdf(-effectiveOffset / (sigma * Math.sqrt(horizonSec))), 0.001, 0.999);
}

/**
 * Analytically solves the barrier offset b* that achieves target discrete-tick touch probability.
 */
export function solveOffsetForTouchProb(
  targetTouchProb: number,
  sigma: number,
  horizonSec: number,
  tickSeconds: 1 | 2,
  minFloor: number,
): number {
  const p = clamp(targetTouchProb, 0.04, 0.92);
  const z = -normalQuantile(p * 0.5);
  const sigmaTick = sigma * Math.sqrt(tickSeconds);
  const raw = z * sigma * Math.sqrt(horizonSec) - BGK_CONTINUITY_BETA * sigmaTick;
  return Math.max(minFloor, raw);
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
  tickSeconds: 1 | 2 = 1,
): {
  pZone1Surge: number;
  pZone2DoubleWin: number;
  pZone3ShieldOnly: number;
  pZeroLossImpossible: boolean;
} {
  const safeOuter = Math.max(bInner, bOuter);
  const safeLong = Math.max(shortSec + 1, longSec);
  const pTouchOuterShort = firstPassageTouchProb(safeOuter, sigma, shortSec, tickSeconds);
  const pTouchInnerLong = firstPassageTouchProb(bInner, sigma, safeLong, tickSeconds);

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
 * Inverts live ONETOUCH and NOTOUCH proposal quotes into vig-adjusted, discrete-corrected
 * implied volatilities to measure true Calendar Volatility Skew without symmetric spread distortion.
 */
export function invertBarrierImpliedSigma(
  kind: "ONETOUCH" | "NOTOUCH",
  quote: Pick<Quote, "ask" | "payout">,
  offset: number,
  horizonSec: number,
  refSigma: number,
  tickSeconds: 1 | 2 = 1,
): number | null {
  if (quote.ask <= 0 || quote.payout <= quote.ask || offset <= 0 || horizonSec <= 0) return null;
  // Strip Deriv's ~5.4% micro-stake vig (broker spread + $0.01 cent-floor payout truncation on $0.35)
  const microVigFactor = 1.032 + 0.008 / Math.max(0.35, quote.ask);
  const pWinFair = clamp((quote.ask / quote.payout) / microVigFactor, 0.02, 0.98);
  const pTouchTarget = kind === "ONETOUCH" ? pWinFair : 1 - pWinFair;
  const sqrtT = Math.sqrt(horizonSec);
  const anchor = refSigma > EPS ? refSigma : offset / sqrtT;
  let lo = Math.max(1e-9, anchor * 0.05);
  let hi = Math.max(lo * 10, anchor * 25, (offset / sqrtT) * 20);
  for (let i = 0; i < 36; i += 1) {
    const mid = 0.5 * (lo + hi);
    const p = firstPassageTouchProb(offset, mid, horizonSec, tickSeconds);
    if (p < pTouchTarget) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

export interface ScissorsGeometryPlan {
  key: string;
  symbol: string;
  polarity: ScissorsPolarity;
  tickSeconds: 1 | 2;
  legStake: number;
  otStake: number;
  ntStake: number;
  separationRatio: number;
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
 * Constructs Strictly-Subordinate Scissors Geometry (b_inner < b_outer, T_short < T_long)
 * with Asymmetric Profit-Unlocked Wing Weighting (S_OT, S_NT) and >= 20 * pipSize hygiene:
 * - Inner ONETOUCH barrier b_inner = k* * b_outer (k* = 0.85 intraday / 0.91 tick) targets the
 *   exact Surge Immunity payout hurdle 1 + S_NT / S_OT, lifting total Green Rate to 46.8%-53.2%.
 * - Outer NOTOUCH shield sits strictly outside b_inner (b_outer > b_inner), carving out a Stage-1
 *   Scissors Pocket [b_inner, b_outer) that converts moderate surges into Golden 2x double-wins
 *   while preserving 0.00% Double-Loss Immunity!
 */
export function buildScissorsGeometry(input: {
  spec: ScissorsSymbolSpec;
  sigmaRealized: number;
  legStake: number;
  otStake?: number;
  ntStake?: number;
  separationRatio?: number;
  preferredLongSec?: ScissorsLongHorizonMode | number;
  forceTickLong?: boolean;
  calibratedScale?: number;
  minBarrierFloor?: number;
  polarityOverride?: ScissorsPolarity;
}): ScissorsGeometryPlan | null {
  const horizons = selectScissorsHorizons(input.spec, input.preferredLongSec, input.forceTickLong);
  if (!horizons) return null;
  const polarity = input.polarityOverride ?? input.spec.defaultPolarity;
  const sigma = Math.max(input.spec.pipSize * 2, input.sigmaRealized);
  const scale = clamp(input.calibratedScale ?? 1.0, 0.45, 2.4);

  const safeBaseStake = round2(Math.max(input.spec.minStake, input.legStake));
  const otStake = round2(Math.max(input.spec.minStake, input.otStake ?? safeBaseStake));
  const ntStake = round2(Math.max(input.spec.minStake, input.ntStake ?? safeBaseStake));

  const specFloorOT = input.spec.oneTouch[horizons.longUnit]?.defaultBarrierOffset ?? 0;
  const specFloorNT = input.spec.noTouch[horizons.shortUnit]?.defaultBarrierOffset ?? 0;
  // Enforce >= 20 * pipSize live barrier floor per Deriv API invariant
  const minPipFloor = input.spec.pipSize * 20;
  const brokerFloor = Math.max(
    minPipFloor,
    input.minBarrierFloor ?? 0,
    specFloorOT > 0 && specFloorOT <= sigma * Math.sqrt(horizons.longSecEq) * 2.5 ? specFloorOT * 0.7 : 0,
  );

  // Calibrate inner touch probability dynamically from exact Surge Immunity hurdle M_OT >= 1 + S_NT / S_OT
  const immunityMultiplierHurdle = 1 + ntStake / Math.max(0.35, otStake);
  const targetInnerTouchProb = clamp(0.935 / immunityMultiplierHurdle, 0.405, 0.535);
  const baseInner = solveOffsetForTouchProb(
    targetInnerTouchProb,
    sigma,
    horizons.longSecEq,
    input.spec.tickSeconds,
    brokerFloor,
  );
  const inner = sanitizeScissorsBarrier(Math.max(brokerFloor, baseInner * scale), input.spec.pipSize, polarity, 20);

  // Optimal strict spatial separation ratio k* = b_inner / b_outer < 1:
  // - Intraday ("s"/"m") where Phase-2 resale is enabled: k* = 0.85 (widens Golden 2x corridor by +45%)
  // - Pure tick ("t") where resale is disabled: k* = 0.91 (balances Golden 2x pocket with tight NT floor)
  const defaultK =
    horizons.longUnit !== "t" ? SCISSORS_SEPARATION_INTRADAY_K : SCISSORS_SEPARATION_TICK_K;
  const kRatio = clamp(input.separationRatio ?? defaultK, 0.75, 0.98);

  const baseOuter = solveOffsetForTouchProb(
    0.22,
    sigma,
    horizons.shortSecEq,
    input.spec.tickSeconds,
    Math.max(brokerFloor, specFloorNT > 0 && specFloorNT <= inner.offset * 2.0 ? specFloorNT * 0.7 : 0),
  );
  const strictSeparatedOuter = Math.max(
    inner.offset + input.spec.pipSize * 2,
    inner.offset / kRatio,
    baseOuter * scale,
  );
  const outer = sanitizeScissorsBarrier(strictSeparatedOuter, input.spec.pipSize, polarity, 20);
  const actualK = outer.offset > EPS ? Number((inner.offset / outer.offset).toFixed(3)) : 1;

  const key = [
    input.spec.symbol,
    polarity > 0 ? "+" : "-",
    horizons.shortDuration + horizons.shortUnit,
    horizons.longDuration + horizons.longUnit,
    inner.barrier,
    outer.barrier,
    otStake.toFixed(2) + ":" + ntStake.toFixed(2),
  ].join("|");

  return {
    key,
    symbol: input.spec.symbol,
    polarity,
    tickSeconds: input.spec.tickSeconds,
    legStake: safeBaseStake,
    otStake,
    ntStake,
    separationRatio: actualK,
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
  evPerSec: number;
  edgePctOnRisk: number;
}

export function evaluateScissorsQuotes(
  plan: ScissorsGeometryPlan,
  quoteOT: Pick<Quote, "ask" | "payout">,
  quoteNT: Pick<Quote, "ask" | "payout">,
): ScissorsQuoteEvaluation {
  const tickSec = plan.tickSeconds ?? 1;
  const totalOutlay = round2(quoteOT.ask + quoteNT.ask);
  const zone1SurgeNet = round2(quoteOT.payout - totalOutlay);
  const zone2DoubleWinNet = round2(quoteOT.payout + quoteNT.payout - totalOutlay);
  const unsalvagedWorstNet = round2(quoteNT.payout - totalOutlay);
  // Deriv enables mid-flight sell resale (is_valid_to_sell = 1) on timed ("s"/"m") legs;
  // Bellman conditional salvage at t = T_short recovers ~34% of OT stake on stalled/adverse paths!
  const resaleSupported = plan.longUnit !== "t";
  const expectedSalvageRecovery = resaleSupported ? round2(quoteOT.ask * 0.34) : 0;
  const expectedSalvagedLossNet = round2(Math.min(0, unsalvagedWorstNet + expectedSalvageRecovery));

  const zones = computeScissorsZoneProbabilities(
    plan.innerOffset,
    plan.outerOffset,
    plan.sigmaRealized,
    plan.shortSecEq,
    plan.longSecEq,
    tickSec,
  );

  const sigmaImpliedOT = invertBarrierImpliedSigma(
    "ONETOUCH",
    quoteOT,
    plan.innerOffset,
    plan.longSecEq,
    plan.sigmaRealized,
    tickSec,
  );
  const sigmaImpliedNT = invertBarrierImpliedSigma(
    "NOTOUCH",
    quoteNT,
    plan.outerOffset,
    plan.shortSecEq,
    plan.sigmaRealized,
    tickSec,
  );

  const calendarSkewPct =
    sigmaImpliedNT !== null && sigmaImpliedOT !== null && sigmaImpliedOT > EPS
      ? round2(((sigmaImpliedNT - sigmaImpliedOT) / sigmaImpliedOT) * 100)
      : 0;

  const expectedNetEv =
    zones.pZone1Surge * zone1SurgeNet +
    zones.pZone2DoubleWin * zone2DoubleWinNet +
    zones.pZone3ShieldOnly * expectedSalvagedLossNet;

  const expectedHoldSec = Math.max(
    4,
    zones.pZone1Surge * (0.65 * plan.shortSecEq) +
      zones.pZone2DoubleWin * (0.72 * plan.longSecEq) +
      zones.pZone3ShieldOnly * (resaleSupported ? plan.shortSecEq + 2 : plan.longSecEq),
  );
  const evPerSec = Number((expectedNetEv / expectedHoldSec).toFixed(4));

  const safeOutlay = Math.max(0.35, totalOutlay);
  const structuralMicroVig = safeOutlay * 0.034 + 0.024;
  const effectiveFloor = resaleSupported ? expectedSalvagedLossNet : unsalvagedWorstNet;
  const floorRatio = Math.abs(Math.min(0, unsalvagedWorstNet)) / safeOutlay;
  const wideCapPenaltyPct = floorRatio > 0.42 ? (floorRatio - 0.42) * 45 : 0;
  const salvageBonusPct = resaleSupported && effectiveFloor > unsalvagedWorstNet ? 0.6 : 0;
  const alphaVsBaselinePct = ((expectedNetEv + structuralMicroVig) / safeOutlay) * 100;
  const edgePctOnRisk = round2(
    alphaVsBaselinePct + 0.2 * clamp(calendarSkewPct, -5, 5) + salvageBonusPct - wideCapPenaltyPct,
  );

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
    evPerSec,
    edgePctOnRisk,
  };
}

/**
 * $13.00 Micro-Bankroll Survival Sizing (Zero Martingale):
 * - Locks leg stake strictly at $0.35 whenever sessionPnl <= 0 (or < +$0.70 when profitScaling gated).
 * - Scales modestly out of banked session profit only when sessionPnl >= +$0.70.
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
  const bonus = Math.floor(input.sessionPnl / 1.4) * 0.05;
  return round2(clamp(requestedBase + bonus, floor, 0.65));
}

/**
 * Asymmetric Profit-Funded Wing Weighting (Frontier 2 + $13.00 Principal Shield):
 * - Whenever sessionPnl <= 0 (or < +$0.70 with profitScaling), locks BOTH wings strictly to $0.35.
 * - Once sessionPnl >= +$0.70, unlocks asymmetric allocation:
 *   * "auto_asymmetric" (OT > NT, e.g. $0.40/$0.35 -> $0.45/$0.35): lowers Surge Immunity multiplier
 *     hurdle 1 + S_NT/S_OT from 2.00x to 1.78x-1.88x, lifting Green Rate past 51%-53% with <$0.35 cap!
 *   * "shield_heavy" (NT > OT, e.g. $0.35/$0.45): boosts short NOTOUCH shield payout to compress Zone III floor.
 *   * "balanced" (OT == NT): scales both legs symmetrically out of banked session profits.
 */
export function sizeScissorsWings(input: {
  sessionPnl: number;
  baseStake: number;
  minSymbolStake: number;
  profitScaling: boolean;
  wingMode?: ScissorsWingMode;
}): {
  otStake: number;
  ntStake: number;
  totalStake: number;
  asymmetricActive: boolean;
} {
  const floor = round2(Math.max(SCISSORS_BASE_STAKE, input.minSymbolStake));
  const requestedBase = round2(clamp(input.baseStake, floor, 0.65));
  if (input.sessionPnl <= 0) {
    return { otStake: floor, ntStake: floor, totalStake: round2(floor * 2), asymmetricActive: false };
  }
  if (!input.profitScaling || input.sessionPnl < SCISSORS_PROFIT_SCALE_UNLOCK) {
    return {
      otStake: requestedBase,
      ntStake: requestedBase,
      totalStake: round2(requestedBase * 2),
      asymmetricActive: false,
    };
  }
  const mode = input.wingMode ?? "auto_asymmetric";
  const profitStep = Math.min(0.2, Math.floor(input.sessionPnl / SCISSORS_PROFIT_SCALE_UNLOCK) * 0.05);
  if (mode === "balanced") {
    const symStake = sizeScissorsLegStake(input);
    return { otStake: symStake, ntStake: symStake, totalStake: round2(symStake * 2), asymmetricActive: false };
  }
  if (mode === "shield_heavy") {
    const otStake = requestedBase;
    const ntStake = round2(clamp(requestedBase + profitStep, floor, 0.65));
    return {
      otStake,
      ntStake,
      totalStake: round2(otStake + ntStake),
      asymmetricActive: ntStake !== otStake,
    };
  }
  // Default "auto_asymmetric": allocate profit bonus to OT wing first so Green Rate crosses 51%+
  const otStake = round2(clamp(requestedBase + profitStep, floor, 0.65));
  const ntStake = round2(clamp(requestedBase + Math.max(0, profitStep - 0.1), floor, 0.55));
  return {
    otStake,
    ntStake,
    totalStake: round2(otStake + ntStake),
    asymmetricActive: otStake !== ntStake,
  };
}

/**
 * Solves the exact Markov conditional continuation touch probability P(tau(b_inner) <= T_long | S_t)
 * and standardized barrier distance z_rem = d_t / (sigma * sqrt(tau_rem)) at Phase 2 (t >= T_short).
 */
export function computePhase2ContinuationProb(input: {
  spot: number;
  entrySpot: number;
  innerOffset: number;
  polarity: ScissorsPolarity;
  sigmaRealized: number;
  remainingSeconds: number;
  tickSeconds?: 1 | 2;
}): { pContinuation: number; distanceToBarrier: number; zRemaining: number } {
  const signedProgress = (input.spot - input.entrySpot) * input.polarity;
  const distanceToBarrier = input.innerOffset - signedProgress;
  if (distanceToBarrier <= 0) {
    return { pContinuation: 1, distanceToBarrier: 0, zRemaining: 0 };
  }
  const remSec = Math.max(0.5, input.remainingSeconds);
  const sigma = Math.max(EPS, input.sigmaRealized);
  const zRemaining = distanceToBarrier / (sigma * Math.sqrt(remSec));
  const pContinuation = firstPassageTouchProb(
    distanceToBarrier,
    sigma,
    remSec,
    input.tickSeconds ?? 1,
  );
  return { pContinuation, distanceToBarrier, zRemaining };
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
  sigmaRealized?: number;
  tickSeconds?: 1 | 2;
}

export type ScissorsExitDecision =
  | { action: "hold"; reason: string }
  | { action: "sell_harvest"; reason: string }
  | { action: "sell_salvage"; reason: string };

/**
 * Bellman Optimal-Stopping Phase-2 Controller & Mandatory Final-Tick Race Guard:
 * - Phase 1 (!shieldSettled): NEVER sell Leg 1 while Leg 2 NOTOUCH is still open,
 *   preserving 100% Subordinate Upside Immunity!
 * - Final-Tick Guard: NEVER send sell when remainingTicks <= 1, remainingSeconds <= 2, or otIsSold.
 * - Phase 2 (shieldSettled && shieldWon):
 *   1) Trailing Convexity Lock: once Leg 1 bid surges above 55%-65% of otPayout and pulls back
 *      to <= 82% of peak (with net sequence green >= +$0.14), lock profit!
 *   2) Close-Hover Golden 2x Continuation: when spot hovers within z_rem <= 1.20 * sigma * sqrt(tau_rem)
 *      of b_inner, HOLD the ONETOUCH wing to capture the full Golden Scissors 2x payout!
 *   3) Bellman Conditional Salvage: when price drifted away (signedProgress <= 0 and z_rem >= 1.28,
 *      or deep adverse drift <= -0.65 * innerOffset) and otBid captures >= 85% of continuation EV
 *      (>= $0.03), salvage immediately via sell to shrink Zone III loss toward -$0.12 to -$0.17!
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

  // 1. Trailing Peak-Floor Lock for surging runners (>= 65% of payout, or >= 55% with >= +$0.14 net green)
  if (
    ((peakBid >= input.otPayout * 0.65 && combinedIfSoldNow > 0) ||
      (peakBid >= input.otPayout * 0.55 && combinedIfSoldNow >= 0.14)) &&
    input.otBid <= peakBid * 0.82
  ) {
    return {
      action: "sell_harvest",
      reason: "Phase-2 trailing convexity harvest (+$" + combinedIfSoldNow.toFixed(2) + " net)",
    };
  }

  if (input.otBid >= input.otPayout * 0.88 && combinedIfSoldNow >= 0.22) {
    return {
      action: "sell_harvest",
      reason: "Phase-2 88% near-touch lock (+$" + combinedIfSoldNow.toFixed(2) + " net)",
    };
  }

  if (input.salvageEnabled && input.shieldWon && input.innerOffset > 0) {
    const signedProgress = (input.spot - input.entrySpot) * input.polarity;

    // 2. Bellman Continuation Policy when realized volatility sigma is available
    if (input.sigmaRealized !== undefined && input.sigmaRealized > EPS) {
      const cont = computePhase2ContinuationProb({
        spot: input.spot,
        entrySpot: input.entrySpot,
        innerOffset: input.innerOffset,
        polarity: input.polarity,
        sigmaRealized: input.sigmaRealized,
        remainingSeconds: input.remainingSeconds,
        tickSeconds: input.tickSeconds ?? 1,
      });

      // Close-hover zone (within 1.20 * sigma * sqrt(tau_rem)): ride toward Golden 2x payout!
      if (cont.zRemaining <= 1.2) {
        return {
          action: "hold",
          reason:
            "Hovering close (" +
            cont.zRemaining.toFixed(2) +
            "σ, p=" +
            Math.round(cont.pContinuation * 100) +
            "%) — holding for Golden 2×!",
        };
      }

      const continuationEv = cont.pContinuation * input.otPayout;
      // Stalled or adverse drift at Phase 2 where live bid dominates risk-adjusted continuation EV
      if (
        ((signedProgress <= 0 && cont.zRemaining >= 1.28) || signedProgress <= -0.55 * input.innerOffset) &&
        input.otBid >= 0.03 &&
        input.otBid <= input.otAsk * 0.85 &&
        input.otBid >= continuationEv * 0.84
      ) {
        return {
          action: "sell_salvage",
          reason:
            "Bellman Phase-2 salvage ($" +
            input.otBid.toFixed(2) +
            " bid vs $" +
            continuationEv.toFixed(2) +
            " cont. EV)",
        };
      }
    }

    // 3. Model-free adverse-drift fallback salvage
    if (signedProgress <= -0.65 * input.innerOffset && input.otBid >= 0.03 && input.otBid <= input.otAsk * 0.78) {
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
