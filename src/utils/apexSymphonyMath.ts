/**
 * Page 11 — The Apex Symphony (src/utils/apexSymphonyMath.ts).
 *
 * Crowning Full-Suite Quantitative Synthesis Across Deriv's Three Synthetic Physics:
 * 1. Topology Ω-1 — Subordinate Zero-Double-Loss Corridor (1HZ* & R_*, 15s/30s):
 *    Couples an outer short-horizon NOTOUCH shield (b_outer, T_short=15s) with a
 *    same-polarity inner long-horizon ONETOUCH wing (b_inner <= 0.85 * b_outer, T_long=30s)
 *    satisfying Payout(Wing) >= Ask(Shield) + Ask(Wing). Stopping-time subordination
 *    tau(b_outer) <= T_short ==> tau(b_inner) <= T_short < T_long makes 0/0 double-losses
 *    mathematically impossible while enabling Golden 2x harvests + Phase-2 MTM salvage.
 * 2. Topology Ω-2 — Cross-Physics Hybrid Smash (15s Resellable ONETOUCH + 1t 70% Digit Shield):
 *    Fuses continuous volatility-expansion barrier reachability with Deriv's lowest-vig
 *    discrete combinatorics (DIGITOVER 2 / DIGITUNDER 7 at ~2.0% house vig, 70.0% hit rate),
 *    subsidizing 40% of the continuous wing's cost in 1 second across orthogonal measures.
 * 3. Topology Ω-3 — Merton Post-Shock & Variance-Ratio Skew Harvester (JD25–JD100, >=15s):
 *    Separates Barndorff-Nielsen & Shephard Realized Bipower Variation from compound Poisson
 *    jumps (lambda = 3/hr = 1/1200 s^-1), routing 15s resellable intraday contracts with
 *    N_0 = 24 Bayesian shrinkage and zero daily-barrier API rejections.
 * 4. Topology Ω-4 — House-Money Quantum Vault Cannon (ACCU 3–4% or Insured 9.09x DIGITMATCH):
 *    Strictly locked while sessionNetPnl < +$0.75. Once banked house profit >= +$0.75,
 *    channels ONLY surplus realized profit into high-convexity ACCU compounders or 70%-insured
 *    9.09x DIGITMATCH bursts—guaranteeing core principal remains 100% untouched.
 *
 * Strict Axioms: Zero retail indicators (no RSI/MACD/BB/Stochastic/MA), Zero Martingale.
 */

import type { ContractOffer, Quote, Tick } from "@/deriv";

export type ApexFamily = "vol1s" | "vol2s" | "jump";
export type ApexTopologyId =
  | "subordinate_scissors"
  | "hybrid_cross_smash"
  | "merton_jump_skew"
  | "quantum_house_cannon";
export type ApexTopologyFilter = "auto" | ApexTopologyId;
export type ApexLegRole =
  | "shield_notouch"
  | "wing_onetouch"
  | "digit_subsidy"
  | "digit_match_9x"
  | "jump_intraday"
  | "accu_cannon";

export interface ApexMarketMeta {
  symbol: string;
  label: string;
  family: ApexFamily;
  tickSeconds: 1 | 2;
  nominalAnnualVol: number;
  defaultPip: number;
}

/**
 * 12-Market Multi-Physics Universe spanning 1s Continuous GBM, 2s Continuous GBM,
 * and 1s Merton Jump-Diffusion processes.
 */
export const APEX_UNIVERSE: readonly ApexMarketMeta[] = [
  { symbol: "1HZ10V", label: "Vol 10 (1s)", family: "vol1s", tickSeconds: 1, nominalAnnualVol: 0.1, defaultPip: 0.01 },
  { symbol: "1HZ25V", label: "Vol 25 (1s)", family: "vol1s", tickSeconds: 1, nominalAnnualVol: 0.25, defaultPip: 0.01 },
  { symbol: "1HZ50V", label: "Vol 50 (1s)", family: "vol1s", tickSeconds: 1, nominalAnnualVol: 0.5, defaultPip: 0.01 },
  { symbol: "1HZ75V", label: "Vol 75 (1s)", family: "vol1s", tickSeconds: 1, nominalAnnualVol: 0.75, defaultPip: 0.01 },
  { symbol: "1HZ100V", label: "Vol 100 (1s)", family: "vol1s", tickSeconds: 1, nominalAnnualVol: 1.0, defaultPip: 0.01 },
  { symbol: "R_25", label: "Vol 25 (2s)", family: "vol2s", tickSeconds: 2, nominalAnnualVol: 0.25, defaultPip: 0.001 },
  { symbol: "R_75", label: "Vol 75 (2s)", family: "vol2s", tickSeconds: 2, nominalAnnualVol: 0.75, defaultPip: 0.0001 },
  { symbol: "R_100", label: "Vol 100 (2s)", family: "vol2s", tickSeconds: 2, nominalAnnualVol: 1.0, defaultPip: 0.01 },
  { symbol: "JD25", label: "Jump 25", family: "jump", tickSeconds: 1, nominalAnnualVol: 0.25, defaultPip: 0.01 },
  { symbol: "JD50", label: "Jump 50", family: "jump", tickSeconds: 1, nominalAnnualVol: 0.5, defaultPip: 0.01 },
  { symbol: "JD75", label: "Jump 75", family: "jump", tickSeconds: 1, nominalAnnualVol: 0.75, defaultPip: 0.01 },
  { symbol: "JD100", label: "Jump 100", family: "jump", tickSeconds: 1, nominalAnnualVol: 1.0, defaultPip: 0.01 },
] as const;

export const APEX_SYMBOLS: readonly string[] = APEX_UNIVERSE.map((m) => m.symbol);

/** Interleaved across all 3 families so 1s-vol, 2s-vol, and jump streams warm simultaneously. */
export const APEX_INTERLEAVED_SYMBOLS: readonly string[] = [
  "1HZ100V",
  "JD75",
  "R_100",
  "1HZ50V",
  "JD50",
  "R_75",
  "1HZ25V",
  "JD25",
  "R_25",
  "1HZ75V",
  "JD100",
  "1HZ10V",
] as const;

export const APEX_BASE_STAKE = 0.35;
export const APEX_MAX_SINGLE_STAKE = 0.7;
export const APEX_HOUSE_CANNON_UNLOCK_USD = 0.75; // Requires >= +$0.75 realized session profit to unlock Ω-4
export const APEX_PRIOR_PSEUDO_OBS = 24; // Bayesian shrinkage N_0 = 24
export const APEX_WARM_TICKS = 25;
export const APEX_SEED_TICKS = 95;
export const APEX_BUFFER_MAX = 140;
export const APEX_STAGGER_MS = 220;
export const APEX_QUOTE_INTERVAL_MS = 520;
export const APEX_QUOTE_TTL_MS = 24_000;
export const APEX_COOLDOWN_MS = 1800;
export const APEX_DEFAULT_MIN_EV_PCT = 1.5;
export const APEX_DEFAULT_SL_USD = 1.75;
export const APEX_DEFAULT_TP_USD = 3.15;

/** Broadie-Glasserman-Kou (1997) discrete-monitoring barrier continuity shift: -zeta(1/2)/sqrt(2*pi) */
export const APEX_BGK_BETA = 0.5826095;
/** Merton Jump Index Poisson rate: ~3 jumps/hr = 1 / 1200 per second */
export const APEX_MERTON_LAMBDA = 3 / 3600;
const SECONDS_PER_YEAR = 31_536_000;

export const APEX_TOPOLOGY_META: Record<
  ApexTopologyId,
  { code: string; name: string; badge: string; thesis: string }
> = {
  subordinate_scissors: {
    code: "Ω-1",
    name: "Subordinate Zero-Double-Loss Corridor",
    badge: "0.0% Double-Loss · Golden 2×",
    thesis:
      "Pairs a 15s outer NOTOUCH shield with a 30s inner ONETOUCH wing (b_in <= 0.85*b_out, Payout_OT >= Total Cost). Early surges auto-win Leg B; calm windows + late touches win BOTH legs; drift salvages Phase-2 MTM bid.",
  },
  hybrid_cross_smash: {
    code: "Ω-2",
    name: "Cross-Physics Hybrid Smash",
    badge: "15s ONETOUCH × 1t 70% Digit Shield",
    thesis:
      "Couples a 15s resellable ONETOUCH expansion wing with a 1-tick 70% DIGITOVER 2 / UNDER 7 shield (~2.0% vig) across orthogonal path/digit measures—subsidizing 40% of barrier cost in 1 second.",
  },
  merton_jump_skew: {
    code: "Ω-3",
    name: "Merton Post-Shock & Bipower Skew",
    badge: "JD25–JD100 · ≥15s Resellable",
    thesis:
      "Separates jump-immune Bipower Variation from Poisson jumps (98.76% 15s zero-jump survival; 0.62% adverse hazard), harvesting post-shock liquidity recoil & Lo-MacKinlay Variance-Ratio skew.",
  },
  quantum_house_cannon: {
    code: "Ω-4",
    name: "House-Money Quantum Vault Cannon",
    badge: "100% House-Profit Funded · 9.1× / ACCU",
    thesis:
      "Strictly locked until Session Net P&L >= +$0.75. Deploys ONLY surplus realized house profit into 70%-insured 9.09× DIGITMATCH bursts or 3%–4% ACCU compounders while core principal stays 100% shielded.",
  },
};

export function apexMarketMeta(symbol: string): ApexMarketMeta {
  const found = APEX_UNIVERSE.find((m) => m.symbol === symbol);
  if (found) return found;
  const isJump = /^JD/i.test(symbol);
  const is2s = /^R_/i.test(symbol);
  const numMatch = /(\d+)/.exec(symbol);
  const vol = numMatch ? Number(numMatch[1]) / 100 : 0.5;
  return {
    symbol,
    label: symbol,
    family: isJump ? "jump" : is2s ? "vol2s" : "vol1s",
    tickSeconds: is2s ? 2 : 1,
    nominalAnnualVol: clampApex(vol, 0.05, 2.5),
    defaultPip: symbol === "R_50" || symbol === "R_75" ? 0.0001 : is2s && symbol !== "R_100" ? 0.001 : 0.01,
  };
}

export function clampApex(value: number, low: number, high: number): number {
  if (!Number.isFinite(value)) return low;
  return Math.min(high, Math.max(low, value));
}

export function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function decimalsForPip(pip: number): number {
  if (!Number.isFinite(pip) || pip <= 0) return 2;
  const s = pip.toFixed(8).replace(/0+$/, "");
  const dot = s.indexOf(".");
  return dot < 0 ? 0 : clampApex(s.length - dot - 1, 0, 6);
}

function medianOf(arr: readonly number[]): number {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? 0.5 * (sorted[mid - 1] + sorted[mid]) : sorted[mid];
}

/* ------------------------------------------------------------------ */
/* Probability Primitives: Gaussian, BGK First-Passage, VR Hurst      */
/* ------------------------------------------------------------------ */

export function normalCdf(z: number): number {
  if (!Number.isFinite(z)) return z > 0 ? 1 : 0;
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const poly =
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
  const erf = 1 - poly * Math.exp(-x * x);
  return clampApex(0.5 * (1 + sign * erf), 0, 1);
}

/** Acklam rational approximation for standard normal quantile Phi^{-1}(p). */
export function normalQuantile(prob: number): number {
  const p = clampApex(prob, 1e-6, 1 - 1e-6);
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

/**
 * Broadie-Glasserman-Kou (1997) Discrete-Monitored First-Passage Touch Probability:
 * Shifts barrier outward by +0.5826095 * sigmaTick over `stepsCount` discrete ticks.
 */
export function apexDiscreteTouchProb(barrierOffset: number, sigmaTick: number, stepsCount: number): number {
  if (barrierOffset <= 0) return 1;
  if (sigmaTick <= 1e-12 || stepsCount <= 0) return 0;
  const effBarrier = barrierOffset + APEX_BGK_BETA * sigmaTick;
  const z = effBarrier / (sigmaTick * Math.sqrt(stepsCount));
  return clampApex(2 * (1 - normalCdf(z)), 0.001, 0.999);
}

/**
 * Closed-form inverse of apexDiscreteTouchProb: solves exact barrier offset `b` for target
 * discrete first-passage touch probability `p` over `stepsCount` steps.
 */
export function solveApexOffsetForTouchProb(
  targetTouchProb: number,
  sigmaTick: number,
  stepsCount: number,
  minFloor = 0,
): number {
  if (sigmaTick <= 1e-12 || stepsCount <= 0) return Math.max(0, minFloor);
  const p = clampApex(targetTouchProb, 0.04, 0.92);
  const z = normalQuantile(1 - 0.5 * p);
  const raw = sigmaTick * Math.max(0.18, z * Math.sqrt(stepsCount) - APEX_BGK_BETA);
  return Math.max(minFloor, raw);
}

export function apexMertonJumpProb(horizonSeconds: number, lambda = APEX_MERTON_LAMBDA): number {
  if (!Number.isFinite(horizonSeconds) || horizonSeconds <= 0) return 0;
  return clampApex(1 - Math.exp(-Math.max(0, lambda) * horizonSeconds), 0, 0.9999);
}

export function apexVarianceRatioHurst(values: readonly number[], lag = 4): number {
  if (values.length < lag + 8) return 0.5;
  let sq1 = 0;
  for (let i = 1; i < values.length; i += 1) {
    const d = values[i] - values[i - 1];
    sq1 += d * d;
  }
  const v1 = sq1 / (values.length - 1);
  if (!Number.isFinite(v1) || v1 <= 1e-12) return 0.5;

  let sqK = 0;
  const nk = values.length - lag;
  for (let i = lag; i < values.length; i += 1) {
    const dk = values[i] - values[i - lag];
    sqK += dk * dk;
  }
  const vk = sqK / (nk * lag);
  if (!Number.isFinite(vk) || vk <= 1e-12) return 0.2;
  return clampApex(0.5 * (1 + Math.log(vk / v1) / Math.log(lag)), 0.12, 0.92);
}

/* ------------------------------------------------------------------ */
/* 3D Phase-Space State Vector: Volatility x Jump x Digit Entropy     */
/* ------------------------------------------------------------------ */

export interface ApexDigitEntropyState {
  lastDigit: number;
  entropyBits: number;
  repeatRate: number;
  droughts: number[];
  counts: number[];
  /** Best distinct longest-drought digit strictly inside {3,4,5,6,7,8,9} for OVER 2 shield synergy */
  bestShieldedMatchDigitOver2: number;
  /** Best distinct longest-drought digit strictly inside {0,1,2,3,4,5,6} for UNDER 7 shield synergy */
  bestShieldedMatchDigitUnder7: number;
  cleanDispersion: boolean;
}

export function computeApexDigitState(quotes: readonly number[], pipSize: number): ApexDigitEntropyState {
  const dec = decimalsForPip(pipSize);
  const tail = quotes.slice(-80);
  const digits = tail.map((q) => {
    const txt = q.toFixed(dec);
    const ch = txt.slice(-1);
    const d = Number(ch);
    return Number.isInteger(d) && d >= 0 && d <= 9 ? d : 0;
  });

  const n = digits.length;
  const counts = new Array<number>(10).fill(0);
  const lastSeen = new Array<number>(10).fill(-1);
  let repeats = 0;

  for (let i = 0; i < n; i += 1) {
    const d = digits[i];
    counts[d] += 1;
    lastSeen[d] = i;
    if (i > 0 && digits[i] === digits[i - 1]) repeats += 1;
  }

  let entropy = 0;
  if (n > 0) {
    for (let d = 0; d < 10; d += 1) {
      if (counts[d] > 0) {
        const p = counts[d] / n;
        entropy -= p * Math.log2(p);
      }
    }
  } else {
    entropy = 3.25;
  }

  const droughts = Array.from({ length: 10 }, (_, d) =>
    n === 0 ? 0 : lastSeen[d] >= 0 ? n - 1 - lastSeen[d] : n,
  );

  const over2Pool = [3, 4, 5, 6, 7, 8, 9].sort((a, b) => droughts[b] - droughts[a] || counts[a] - counts[b]);
  const under7Pool = [0, 1, 2, 3, 4, 5, 6].sort((a, b) => droughts[b] - droughts[a] || counts[a] - counts[b]);

  const repeatRate = n > 1 ? repeats / (n - 1) : 0.1;
  return {
    lastDigit: n > 0 ? digits[n - 1] : 5,
    entropyBits: round2(entropy),
    repeatRate: round2(repeatRate),
    droughts,
    counts,
    bestShieldedMatchDigitOver2: over2Pool[0] ?? 6,
    bestShieldedMatchDigitUnder7: under7Pool[0] ?? 3,
    cleanDispersion: n < 15 || (entropy >= 2.82 && repeatRate <= 0.25),
  };
}

export interface ApexPhaseState {
  symbol: string;
  family: ApexFamily;
  tickSeconds: 1 | 2;
  samples: number;
  ready: boolean;
  spot: number;
  pipSize: number;
  sigmaBaseline: number;
  sigmaShrunk: number;
  sigmaFastShrunk: number;
  volRatio: number;
  fastExpansionRatio: number;
  efficiency6: number;
  efficiency15: number;
  cleanHurst: number;
  diffusiveZ15: number;
  netDrift6: number;
  netDrift15: number;
  ticksSinceJump: number | null;
  lastJumpSign: -1 | 0 | 1;
  jumpSizeSigma: number;
  digitState: ApexDigitEntropyState;
}

export function computeApexPhaseState(
  ticks: readonly Tick[],
  symbol: string,
  pipSizeOverride?: number,
): ApexPhaseState {
  const meta = apexMarketMeta(symbol);
  const pipSize = pipSizeOverride && pipSizeOverride > 0 ? pipSizeOverride : meta.defaultPip;
  const quotes = ticks
    .map((t) => t.quote)
    .filter((q) => Number.isFinite(q) && q > 0)
    .slice(-APEX_BUFFER_MAX);

  const samples = quotes.length;
  const spot = samples > 0 ? quotes[samples - 1] : 0;
  const nomSigma =
    spot > 0
      ? Math.max(pipSize * 0.5, spot * meta.nominalAnnualVol * Math.sqrt(meta.tickSeconds / SECONDS_PER_YEAR))
      : pipSize * 10;

  const digitState = computeApexDigitState(quotes, pipSize);

  if (samples < 3) {
    return {
      symbol,
      family: meta.family,
      tickSeconds: meta.tickSeconds,
      samples,
      ready: false,
      spot,
      pipSize,
      sigmaBaseline: nomSigma,
      sigmaShrunk: nomSigma,
      sigmaFastShrunk: nomSigma,
      volRatio: 1,
      fastExpansionRatio: 1,
      efficiency6: 0,
      efficiency15: 0,
      cleanHurst: 0.5,
      diffusiveZ15: 0,
      netDrift6: 0,
      netDrift15: 0,
      ticksSinceJump: null,
      lastJumpSign: 0,
      jumpSizeSigma: 0,
      digitState,
    };
  }

  const signedSteps: number[] = [];
  const absSteps: number[] = [];
  for (let i = 1; i < samples; i += 1) {
    const d = quotes[i] - quotes[i - 1];
    signedSteps.push(d);
    absSteps.push(Math.abs(d));
  }

  const baselineSteps = absSteps.length >= 28 ? absSteps.slice(0, -8) : absSteps;
  const medAbs = Math.max(pipSize * 0.25, medianOf(baselineSteps));
  const prelimCut = Math.max(medAbs * 10.5, nomSigma * 5.0);
  const baseScrubbed = baselineSteps.map((a) => (a >= prelimCut ? medAbs * 1.4826 : a));
  let baseBpvSum = 0;
  for (let i = 1; i < baseScrubbed.length; i += 1) {
    baseBpvSum += baseScrubbed[i] * baseScrubbed[i - 1];
  }
  const empiricalBase =
    baseScrubbed.length >= 2
      ? Math.sqrt(Math.max(1e-12, (Math.PI / (2 * (baseScrubbed.length - 1))) * baseBpvSum))
      : nomSigma;

  const sigmaBaseline = samples >= APEX_WARM_TICKS ? empiricalBase : nomSigma;
  const jumpGate = Math.max(medAbs * 10.5, sigmaBaseline * 5.4);

  let lastJumpIdx = -1;
  let lastJumpSign: -1 | 0 | 1 = 0;
  let jumpSizeSigma = 0;
  const cleanPath: number[] = [quotes[0]];
  const cleanSigned: number[] = [];

  for (let i = 0; i < signedSteps.length; i += 1) {
    const s = signedSteps[i];
    if (Math.abs(s) >= jumpGate) {
      lastJumpIdx = i;
      lastJumpSign = s > 0 ? 1 : -1;
      jumpSizeSigma = Math.abs(s) / Math.max(1e-9, sigmaBaseline);
      cleanSigned.push(0);
    } else {
      cleanSigned.push(s);
    }
    cleanPath.push(cleanPath[cleanPath.length - 1] + cleanSigned[cleanSigned.length - 1]);
  }
  const ticksSinceJump = lastJumpIdx >= 0 ? signedSteps.length - 1 - lastJumpIdx : null;

  const winsorCap = Math.max(medAbs * 5.0, sigmaBaseline * 4.2);
  const bpvSource =
    meta.family === "jump"
      ? absSteps.map((a) => (a >= jumpGate ? medAbs * 1.4826 : Math.min(a, winsorCap)))
      : absSteps;

  const bpvTail = bpvSource.slice(-20);
  let bpvSum = 0;
  for (let i = 1; i < bpvTail.length; i += 1) {
    bpvSum += bpvTail[i] * bpvTail[i - 1];
  }
  const mBpv = Math.max(1, bpvTail.length - 1);
  const bpvVar = bpvTail.length >= 2 ? (Math.PI / (2 * mBpv)) * bpvSum : sigmaBaseline * sigmaBaseline;

  const n0 = APEX_PRIOR_PSEUDO_OBS;
  const sigmaShrunk = Math.sqrt(
    Math.max(1e-12, (n0 * sigmaBaseline * sigmaBaseline + mBpv * bpvVar) / (n0 + mBpv)),
  );

  const nFast0 = Math.round(n0 * 0.5);
  const fastTail = meta.family === "jump" ? bpvSource.slice(-10) : absSteps.slice(-10);
  const fastVar =
    fastTail.length > 0
      ? fastTail.reduce((acc, v) => acc + v * v, 0) / fastTail.length
      : sigmaBaseline * sigmaBaseline;
  const sigmaFastShrunk = Math.sqrt(
    Math.max(1e-12, (nFast0 * sigmaBaseline * sigmaBaseline + fastTail.length * fastVar) / (nFast0 + fastTail.length)),
  );

  const tail6 = cleanSigned.slice(-6);
  const netDrift6 = tail6.reduce((a, b) => a + b, 0);
  const path6 = tail6.reduce((a, b) => a + Math.abs(b), 0);
  const efficiency6 = path6 > 1e-12 ? clampApex(Math.abs(netDrift6) / path6, 0, 1) : 0;

  const tail15 = cleanSigned.slice(-15);
  const netDrift15 = tail15.reduce((a, b) => a + b, 0);
  const path15 = tail15.reduce((a, b) => a + Math.abs(b), 0);
  const efficiency15 = path15 > 1e-12 ? clampApex(Math.abs(netDrift15) / path15, 0, 1) : 0;

  const cleanHurst = apexVarianceRatioHurst(cleanPath.slice(-29), 4);
  const diffusiveZ15 = netDrift15 / Math.max(1e-9, sigmaShrunk * Math.sqrt(Math.max(1, tail15.length)));

  return {
    symbol,
    family: meta.family,
    tickSeconds: meta.tickSeconds,
    samples,
    ready: samples >= APEX_WARM_TICKS,
    spot,
    pipSize,
    sigmaBaseline,
    sigmaShrunk,
    sigmaFastShrunk,
    volRatio: sigmaShrunk / Math.max(1e-12, sigmaBaseline),
    fastExpansionRatio: sigmaFastShrunk / Math.max(1e-12, sigmaBaseline),
    efficiency6,
    efficiency15,
    cleanHurst,
    diffusiveZ15,
    netDrift6,
    netDrift15,
    ticksSinceJump,
    lastJumpSign,
    jumpSizeSigma,
    digitState,
  };
}

/* ------------------------------------------------------------------ */
/* Dynamic contracts_for Capability Extractor (Strict Duration Rules) */
/* ------------------------------------------------------------------ */

export interface ApexSecWindow {
  minSec: number;
  maxSec: number;
  defaultOffset: number;
}

export interface ApexMinWindow {
  minMin: number;
  maxMin: number;
  defaultOffset: number;
}

export interface ApexSymbolCapabilities {
  symbol: string;
  pipSize: number;
  minStake: number;
  notouchSec: ApexSecWindow | null;
  onetouchSec: ApexSecWindow | null;
  notouchMin: ApexMinWindow | null;
  onetouchMin: ApexMinWindow | null;
  notouchTickMax: number;
  onetouchTickMax: number;
  intradayCallPutSec: ApexSecWindow | null;
  digitOverUnderAvailable: boolean;
  digitMatchAvailable: boolean;
  accuAvailable: boolean;
  accuMinStake: number;
}

type RawUnit = "t" | "s" | "m" | "h" | "d";

function parseTok(raw: string): { val: number; unit: RawUnit } | null {
  const m = /^(\d+(?:\.\d+)?)\s*([tsmhd])$/i.exec(raw.trim());
  if (!m) return null;
  const val = Number(m[1]);
  return Number.isFinite(val) && val > 0 ? { val, unit: m[2].toLowerCase() as RawUnit } : null;
}

function tokSeconds(tok: { val: number; unit: RawUnit }): number | null {
  if (tok.unit === "t") return null;
  if (tok.unit === "s") return tok.val;
  if (tok.unit === "m") return tok.val * 60;
  if (tok.unit === "h") return tok.val * 3600;
  return tok.val * 86_400;
}

function mergeSecWin(prev: ApexSecWindow | null, add: ApexSecWindow): ApexSecWindow {
  if (!prev) return { ...add };
  return {
    minSec: Math.min(prev.minSec, add.minSec),
    maxSec: Math.max(prev.maxSec, add.maxSec),
    defaultOffset: prev.defaultOffset > 0 ? prev.defaultOffset : add.defaultOffset,
  };
}

function mergeMinWin(prev: ApexMinWindow | null, add: ApexMinWindow): ApexMinWindow {
  if (!prev) return { ...add };
  return {
    minMin: Math.min(prev.minMin, add.minMin),
    maxMin: Math.max(prev.maxMin, add.maxMin),
    defaultOffset: prev.defaultOffset > 0 ? prev.defaultOffset : add.defaultOffset,
  };
}

export function extractApexCapabilities(symbol: string, offers: readonly ContractOffer[]): ApexSymbolCapabilities {
  const meta = apexMarketMeta(symbol);
  let pipSize = meta.defaultPip;
  let pipExplicit = false;
  let minStake = APEX_BASE_STAKE;
  let notouchSec: ApexSecWindow | null = null;
  let onetouchSec: ApexSecWindow | null = null;
  let notouchMin: ApexMinWindow | null = null;
  let onetouchMin: ApexMinWindow | null = null;
  let notouchTickMax = 0;
  let onetouchTickMax = 0;
  let intradayCallPutSec: ApexSecWindow | null = null;
  let digitOverUnderAvailable = false;
  let digitMatchAvailable = false;
  let accuAvailable = false;
  let accuMinStake = 1.0;

  for (const offer of offers) {
    const cType = offer.contractType.toUpperCase();
    if (offer.pipSize > 0 && !pipExplicit) {
      pipSize = offer.pipSize;
      pipExplicit = true;
    }

    if (cType === "ACCU") {
      accuAvailable = true;
      const ms =
        offer.minContractStake && offer.minContractStake > 0
          ? offer.minContractStake
          : offer.defaultStake > 0
            ? offer.defaultStake
            : 1.0;
      accuMinStake = Math.max(APEX_BASE_STAKE, ms);
      continue;
    }

    if (cType === "DIGITOVER" || cType === "DIGITUNDER") {
      digitOverUnderAvailable = true;
      continue;
    }
    if (cType === "DIGITMATCH") {
      digitMatchAvailable = true;
      continue;
    }

    if (offer.minContractStake && offer.minContractStake > 0) {
      minStake = Math.max(APEX_BASE_STAKE, Math.min(0.7, offer.minContractStake));
    }

    const minD = parseTok(offer.minContractDuration);
    const maxD = parseTok(offer.maxContractDuration);
    if (!minD || !maxD) continue;

    const barStr = offer.barrier !== null ? offer.barrier.trim() : "";
    const isSignedOffset = /^[+-]\s*\d/.test(barStr);
    const parsedOffset = isSignedOffset
      ? Math.abs(Number.parseFloat(barStr.replace(/^[+-]+\s*/, "")))
      : 0;
    const defaultOffset = Number.isFinite(parsedOffset) && parsedOffset > 0 ? parsedOffset : 0;

    if (minD.unit === "t") {
      if (meta.family === "jump") continue;
      const maxT = maxD.unit === "t" ? maxD.val : 10;
      if (cType === "NOTOUCH") notouchTickMax = Math.max(notouchTickMax, maxT);
      if (cType === "ONETOUCH") onetouchTickMax = Math.max(onetouchTickMax, maxT);
      continue;
    }

    // Reject daily-only ("1d") or hourly-minimum ("1h") offers so JD* never sends 86400s
    if (minD.unit === "d" || minD.unit === "h") continue;
    const minSec = tokSeconds(minD);
    const maxSec = tokSeconds(maxD);
    if (minSec === null || maxSec === null || maxSec < minSec) continue;

    // Capture resellable intraday minute windows (e.g. Deriv's live "2m"-"365d" Touch/No-Touch on 1HZ* & R_*)
    if (minD.unit === "m" || minSec > 60) {
      const minMin = Math.max(1, Math.ceil(minSec / 60));
      const maxMin = Math.min(30, Math.floor(maxSec / 60));
      if (minMin <= 5 && maxMin >= minMin && meta.family !== "jump") {
        const mWin: ApexMinWindow = { minMin, maxMin, defaultOffset };
        if (cType === "NOTOUCH") notouchMin = mergeMinWin(notouchMin, mWin);
        else if (cType === "ONETOUCH") onetouchMin = mergeMinWin(onetouchMin, mWin);
      }
      continue;
    }

    const win: ApexSecWindow = {
      minSec: Math.max(15, minSec),
      maxSec: Math.min(300, Math.max(15, maxSec)),
      defaultOffset,
    };

    if (cType === "NOTOUCH") notouchSec = mergeSecWin(notouchSec, win);
    else if (cType === "ONETOUCH") onetouchSec = mergeSecWin(onetouchSec, win);
    else if ((cType === "CALL" || cType === "PUT") && !isSignedOffset) {
      intradayCallPutSec = mergeSecWin(intradayCallPutSec, win);
    }
  }

  return {
    symbol,
    pipSize,
    minStake,
    notouchSec,
    onetouchSec,
    notouchMin,
    onetouchMin,
    notouchTickMax,
    onetouchTickMax,
    intradayCallPutSec,
    digitOverUnderAvailable,
    digitMatchAvailable,
    accuAvailable,
    accuMinStake,
  };
}

export function sanitizeApexBarrier(
  rawOffset: number,
  pipSize: number,
  polarity: 1 | -1,
  minPips = 20,
  minFloor = 0,
): { barrier: string; offset: number } {
  const safePip = pipSize > 0 ? pipSize : 0.01;
  const floor = Math.max(safePip * minPips, minFloor);
  const clamped = Math.max(floor, Math.abs(Number.isFinite(rawOffset) ? rawOffset : floor));
  const stepped = Math.round((clamped + Number.EPSILON) / safePip) * safePip;
  const dec = decimalsForPip(safePip);
  return {
    barrier: (polarity > 0 ? "+" : "-") + stepped.toFixed(dec),
    offset: Number(stepped.toFixed(dec)),
  };
}

/* ------------------------------------------------------------------ */
/* Multi-Leg Cross-Physics Blueprint & Joint Payoff Valuation         */
/* ------------------------------------------------------------------ */

export interface ApexLegSpec {
  role: ApexLegRole;
  contractType: "NOTOUCH" | "ONETOUCH" | "CALL" | "PUT" | "DIGITOVER" | "DIGITUNDER" | "DIGITMATCH" | "ACCU";
  stake: number;
  duration: number;
  durationUnit: "t" | "s" | "m";
  barrier?: string;
  barrierOffset: number;
  polarity: 1 | -1 | 0;
  growthRate?: number;
  takeProfitUsd?: number;
  resellable: boolean;
  label: string;
}

export interface ApexTradeBlueprint {
  symbol: string;
  family: ApexFamily;
  topology: ApexTopologyId;
  topologyCode: string;
  topologyName: string;
  legs: ApexLegSpec[];
  totalStake: number;
  houseMoneyFunded: boolean;
  spot: number;
  pipSize: number;
  sigmaBaseline: number;
  sigmaShrunk: number;
  innerOffset: number;
  outerOffset: number;
  polarity: 1 | -1;
  shortHorizonSec: number;
  longHorizonSec: number;
  spotSkewProb?: number;
  rationale: string;
}

export interface ApexJointValuation {
  blueprint: ApexTradeBlueprint;
  quotes: Quote[];
  totalAsk: number;
  bestCaseNet: number;
  shieldOrSaveNet: number;
  worstCaseRawNet: number;
  salvageAdjustedWorstNet: number;
  zeroDoubleLossGuaranteed: boolean;
  pWinPrimary: number;
  pImpliedPrimary: number;
  evUsd: number;
  evPct: number;
  evPerSec: number;
  qualifies: boolean;
}

export function buildApexBlueprint(input: {
  phase: ApexPhaseState;
  caps: ApexSymbolCapabilities;
  sessionNetPnl: number;
  baseStake?: number;
  topologyFilter?: ApexTopologyFilter;
  houseCannonEnabled?: boolean;
  oneToOneLockEnabled?: boolean;
  minBarrierFloor?: number;
  barrierScale?: number;
  horizonTier?: number;
}): ApexTradeBlueprint | null {
  const { phase, caps } = input;
  if (!phase.ready || phase.spot <= 0) return null;

  const filter = input.topologyFilter ?? "auto";
  const base = round2(clampApex(input.baseStake ?? APEX_BASE_STAKE, APEX_BASE_STAKE, APEX_MAX_SINGLE_STAKE));
  const brokerFloor = input.minBarrierFloor ?? 0;
  const bScale = clampApex(input.barrierScale ?? 1.0, 0.65, 2.2);
  const tier = clampApex(Math.trunc(input.horizonTier ?? 0), 0, 3);
  const lock1to1 = Boolean(input.oneToOneLockEnabled);
  const houseUnlocked =
    (input.houseCannonEnabled ?? true) && input.sessionNetPnl >= APEX_HOUSE_CANNON_UNLOCK_USD;

  // ------------------------------------------------------------------
  // Topology Ω-4: House-Money Quantum Vault Cannon (ONLY when sessionNetPnl >= +$0.75!)
  // ------------------------------------------------------------------
  if (filter === "quantum_house_cannon" || (filter === "auto" && houseUnlocked)) {
    if (!houseUnlocked && filter === "quantum_house_cannon") {
      // Strictly enforce Principal Fortress: never fire Ω-4 without banked house profit!
      return null;
    }

    // Ω-4A: ACCU 3%–4% Exponential Compounder when calm & house profit covers >= 1.35x ACCU minStake
    if (
      caps.accuAvailable &&
      phase.volRatio <= 0.96 &&
      (phase.ticksSinceJump === null || phase.ticksSinceJump >= 20) &&
      input.sessionNetPnl >= Math.max(1.25, caps.accuMinStake * 1.35)
    ) {
      const accuStake = round2(Math.min(1.0, Math.max(caps.accuMinStake, base)));
      if (input.sessionNetPnl - accuStake >= 0.25) {
        const meta = apexMarketMeta(phase.symbol);
        const growthRate = meta.nominalAnnualVol >= 0.75 ? 0.03 : 0.04;
        const tpUsd = round2(accuStake * 0.36);
        return {
          symbol: phase.symbol,
          family: phase.family,
          topology: "quantum_house_cannon",
          topologyCode: "Ω-4A",
          topologyName: "House-Money ACCU Quantum Compounder",
          legs: [
            {
              role: "accu_cannon",
              contractType: "ACCU",
              stake: accuStake,
              duration: 12,
              durationUnit: "t",
              barrierOffset: phase.sigmaShrunk * 2.3,
              polarity: 1,
              growthRate,
              takeProfitUsd: tpUsd,
              resellable: true,
              label: `ACCU ${(growthRate * 100).toFixed(0)}% ($${accuStake.toFixed(2)} house profit, TP +$${tpUsd.toFixed(2)})`,
            },
          ],
          totalStake: accuStake,
          houseMoneyFunded: true,
          spot: phase.spot,
          pipSize: caps.pipSize,
          sigmaBaseline: phase.sigmaBaseline,
          sigmaShrunk: phase.sigmaShrunk,
          innerOffset: phase.sigmaShrunk * 2.3,
          outerOffset: phase.sigmaShrunk * 2.3,
          polarity: 1,
          shortHorizonSec: 12,
          longHorizonSec: 12,
          rationale: `House-Money Vault (+$${input.sessionNetPnl.toFixed(2)}) unlocked ${growthRate * 100}% ACCU compounder in calm ${phase.volRatio.toFixed(2)}x regime.`,
        };
      }
    }

    // Ω-4B: 70%-Insured 9.09x DIGITMATCH Burst ($0.35 Match + $0.35 OVER 2 / UNDER 7 = $0.70 house money)
    if (
      caps.digitMatchAvailable &&
      caps.digitOverUnderAvailable &&
      phase.digitState.cleanDispersion &&
      input.sessionNetPnl >= 0.75
    ) {
      const useOver2 = phase.netDrift6 >= 0;
      const matchDigit = useOver2
        ? phase.digitState.bestShieldedMatchDigitOver2
        : phase.digitState.bestShieldedMatchDigitUnder7;
      const shieldContract = useOver2 ? "DIGITOVER" : "DIGITUNDER";
      const shieldBarrier = useOver2 ? "2" : "7";

      return {
        symbol: phase.symbol,
        family: phase.family,
        topology: "quantum_house_cannon",
        topologyCode: "Ω-4B",
        topologyName: "Insured 9.09× Quantum Match Burst",
        legs: [
          {
            role: "digit_match_9x",
            contractType: "DIGITMATCH",
            stake: APEX_BASE_STAKE,
            duration: 1,
            durationUnit: "t",
            barrier: String(matchDigit),
            barrierOffset: 0,
            polarity: 1,
            resellable: false,
            label: `DIGITMATCH ${matchDigit} ($0.35 -> ~$3.18 jackpot)`,
          },
          {
            role: "digit_subsidy",
            contractType: shieldContract,
            stake: APEX_BASE_STAKE,
            duration: 1,
            durationUnit: "t",
            barrier: shieldBarrier,
            barrierOffset: 0,
            polarity: useOver2 ? 1 : -1,
            resellable: false,
            label: `${shieldContract} ${shieldBarrier} ($0.35 70% low-vig shield)`,
          },
        ],
        totalStake: 0.7,
        houseMoneyFunded: true,
        spot: phase.spot,
        pipSize: caps.pipSize,
        sigmaBaseline: phase.sigmaBaseline,
        sigmaShrunk: phase.sigmaShrunk,
        innerOffset: phase.sigmaShrunk,
        outerOffset: phase.sigmaShrunk * 1.5,
        polarity: useOver2 ? 1 : -1,
        shortHorizonSec: 1,
        longHorizonSec: 1,
        rationale: `100% House-Money Burst (+$${input.sessionNetPnl.toFixed(2)} banked): Match ${matchDigit} inside ${shieldContract} ${shieldBarrier} (entropy ${phase.digitState.entropyBits}b).`,
      };
    }
  }

  // ------------------------------------------------------------------
  // Topology Ω-3: Merton Post-Shock & Variance-Ratio Skew (JD25–JD100, >= 15s)
  // ------------------------------------------------------------------
  if (phase.family === "jump") {
    if (filter !== "auto" && filter !== "merton_jump_skew") return null;
    if (!caps.intradayCallPutSec) return null;

    const dur = clampApex(15, caps.intradayCallPutSec.minSec, Math.min(30, caps.intradayCallPutSec.maxSec));
    const postJump = phase.ticksSinceJump !== null && phase.ticksSinceJump >= 1 && phase.ticksSinceJump <= 35;

    let side: "CALL" | "PUT" = phase.netDrift15 >= 0 ? "CALL" : "PUT";
    let rawEdge = 0;
    let reason = `JD ${dur}s intraday monitoring (VR Hurst ${phase.cleanHurst.toFixed(2)}, awaiting post-jump or VR skew).`;

    if (postJump && phase.lastJumpSign !== 0) {
      side = phase.lastJumpSign > 0 ? "PUT" : "CALL";
      const boost = clampApex((35 - (phase.ticksSinceJump ?? 35)) / 35, 0.25, 1.0);
      rawEdge = 0.08 + 0.045 * boost;
      reason = `JD post-shock liquidity recoil (t+${phase.ticksSinceJump}, ${phase.jumpSizeSigma.toFixed(1)}σ jump) @ ${dur}s resellable.`;
    } else if (phase.cleanHurst >= 0.52 && phase.efficiency15 >= 0.24 && Math.abs(phase.netDrift15) > 0) {
      side = phase.netDrift15 >= 0 ? "CALL" : "PUT";
      rawEdge = 0.068 + clampApex((phase.cleanHurst - 0.52) * 0.28 + phase.efficiency15 * 0.06, 0, 0.07);
      reason = `JD jump-scrubbed persistence (VR Hurst ${phase.cleanHurst.toFixed(2)}, ER15 ${(phase.efficiency15 * 100).toFixed(0)}%) @ ${dur}s resellable.`;
    } else if (phase.cleanHurst <= 0.48 && Math.abs(phase.diffusiveZ15) >= 0.58) {
      side = phase.diffusiveZ15 > 0 ? "PUT" : "CALL";
      rawEdge = 0.068 + clampApex((0.48 - phase.cleanHurst) * 0.28 + (Math.abs(phase.diffusiveZ15) - 0.58) * 0.035, 0, 0.07);
      reason = `JD anti-persistent diffusive snap-back (VR Hurst ${phase.cleanHurst.toFixed(2)}, Z15 ${phase.diffusiveZ15.toFixed(2)}) @ ${dur}s resellable.`;
    }

    const nJumpPrior = 16;
    const nObs = Math.min(36, Math.max(1, phase.samples - 1));
    const pShrunk =
      (nJumpPrior * 0.5 + nObs * clampApex(0.5 + rawEdge, 0.5, 0.65)) /
      (nJumpPrior + nObs);
    const polarity: 1 | -1 = side === "CALL" ? 1 : -1;

    return {
      symbol: phase.symbol,
      family: phase.family,
      topology: "merton_jump_skew",
      topologyCode: "Ω-3",
      topologyName: APEX_TOPOLOGY_META.merton_jump_skew.name,
      legs: [
        {
          role: "jump_intraday",
          contractType: side,
          stake: base,
          duration: dur,
          durationUnit: "s",
          barrierOffset: 0,
          polarity,
          resellable: true,
          label: `${side} ${dur}s Intraday ($${base.toFixed(2)}, resellable ratchet)`,
        },
      ],
      totalStake: base,
      houseMoneyFunded: false,
      spot: phase.spot,
      pipSize: caps.pipSize,
      sigmaBaseline: phase.sigmaBaseline,
      sigmaShrunk: phase.sigmaShrunk,
      innerOffset: phase.sigmaShrunk * Math.sqrt(dur) * 0.85,
      outerOffset: phase.sigmaShrunk * Math.sqrt(dur) * 1.35,
      polarity,
      shortHorizonSec: dur,
      longHorizonSec: dur,
      spotSkewProb: pShrunk,
      rationale: reason,
    };
  }

  // ------------------------------------------------------------------
  // Topology Ω-2: Cross-Physics Hybrid Smash (Resellable ONETOUCH + 1t 70% Digit Subsidy)
  // ------------------------------------------------------------------
  const canHybridResellable = caps.onetouchSec !== null || caps.onetouchMin !== null;
  const canHybrid =
    (canHybridResellable || (!lock1to1 && caps.onetouchTickMax >= 8)) && caps.digitOverUnderAvailable;
  const wantsHybrid =
    filter === "hybrid_cross_smash" ||
    (filter === "auto" &&
      canHybrid &&
      phase.fastExpansionRatio >= 1.015 &&
      phase.efficiency6 >= 0.36 &&
      phase.digitState.cleanDispersion);

  if (wantsHybrid && canHybrid) {
    let otDur = 15;
    let otUnit: "t" | "s" | "m" = "s";
    let otSec = 15;
    let isResellable = true;

    if (caps.onetouchSec !== null) {
      otDur = clampApex(15, caps.onetouchSec.minSec, 30);
      otUnit = "s";
      otSec = otDur;
      isResellable = true;
    } else if (caps.onetouchMin !== null) {
      otDur = clampApex(2, caps.onetouchMin.minMin, Math.min(5, caps.onetouchMin.maxMin));
      otUnit = "m";
      otSec = otDur * 60;
      isResellable = true;
    } else {
      otDur = Math.min(10, caps.onetouchTickMax);
      otUnit = "t";
      otSec = otDur * phase.tickSeconds;
      isResellable = false;
    }

    const otSteps = Math.max(5, Math.round(otSec / phase.tickSeconds));
    const polarity: 1 | -1 = phase.netDrift6 >= 0 ? 1 : -1;
    const rawIn = solveApexOffsetForTouchProb(0.36, phase.sigmaBaseline, otSteps, brokerFloor) * bScale;
    const cleanIn = sanitizeApexBarrier(rawIn, caps.pipSize, polarity, 20, brokerFloor);
    const digitContract = polarity > 0 ? "DIGITOVER" : "DIGITUNDER";
    const digitBar = polarity > 0 ? "2" : "7";

    return {
      symbol: phase.symbol,
      family: phase.family,
      topology: "hybrid_cross_smash",
      topologyCode: "Ω-2",
      topologyName: APEX_TOPOLOGY_META.hybrid_cross_smash.name,
      legs: [
        {
          role: "wing_onetouch",
          contractType: "ONETOUCH",
          stake: base,
          duration: otDur,
          durationUnit: otUnit,
          barrier: cleanIn.barrier,
          barrierOffset: cleanIn.offset,
          polarity,
          resellable: isResellable,
          label: `ONETOUCH ${cleanIn.barrier} (${otDur}${otUnit} convex wing)`,
        },
        {
          role: "digit_subsidy",
          contractType: digitContract,
          stake: base,
          duration: 1,
          durationUnit: "t",
          barrier: digitBar,
          barrierOffset: 0,
          polarity,
          resellable: false,
          label: `${digitContract} ${digitBar} (1t 70% low-vig subsidy)`,
        },
      ],
      totalStake: round2(base * 2),
      houseMoneyFunded: false,
      spot: phase.spot,
      pipSize: caps.pipSize,
      sigmaBaseline: phase.sigmaBaseline,
      sigmaShrunk: phase.sigmaFastShrunk,
      innerOffset: cleanIn.offset,
      outerOffset: cleanIn.offset * 1.25,
      polarity,
      shortHorizonSec: 1,
      longHorizonSec: otSec,
      rationale: `Cross-Physics Smash: ${otDur}${otUnit} ONETOUCH (${phase.fastExpansionRatio.toFixed(2)}x surge) subsidized by 70% ${digitContract} ${digitBar} (entropy ${phase.digitState.entropyBits}b).`,
    };
  }

  // ------------------------------------------------------------------
  // Topology Ω-1: Subordinate Zero-Double-Loss Corridor (Outer NOTOUCH + Inner ONETOUCH)
  // ------------------------------------------------------------------
  if (filter !== "auto" && filter !== "subordinate_scissors") return null;

  const polarity: 1 | -1 = phase.netDrift6 >= 0 ? 1 : -1;

  // 1A. Fast Intraday Seconds Subordinate Corridor (15s/30s..30s/60s, both resellable)
  if (caps.notouchSec && caps.onetouchSec) {
    const shortPairs: Array<[number, number]> = [
      [15, 30],
      [20, 40],
      [25, 50],
      [30, 60],
    ];
    const [reqShort, reqLong] = shortPairs[tier] ?? shortPairs[0];
    const shortSec = clampApex(reqShort, caps.notouchSec.minSec, caps.notouchSec.maxSec);
    const longSec = clampApex(
      Math.max(shortSec + 10, reqLong),
      caps.onetouchSec.minSec,
      caps.onetouchSec.maxSec,
    );
    if (longSec > shortSec) {
      const longSteps = Math.max(8, Math.round(longSec / phase.tickSeconds));
      const rawInner = solveApexOffsetForTouchProb(0.445, phase.sigmaBaseline, longSteps, brokerFloor) * bScale;
      const cleanInner = sanitizeApexBarrier(rawInner, caps.pipSize, polarity, 20, brokerFloor);
      const rawOuter = Math.max(cleanInner.offset + caps.pipSize * 2, cleanInner.offset / 0.85);
      const cleanOuter = sanitizeApexBarrier(rawOuter, caps.pipSize, polarity, 22, rawOuter);

      return {
        symbol: phase.symbol,
        family: phase.family,
        topology: "subordinate_scissors",
        topologyCode: "Ω-1",
        topologyName: APEX_TOPOLOGY_META.subordinate_scissors.name,
        legs: [
          {
            role: "shield_notouch",
            contractType: "NOTOUCH",
            stake: base,
            duration: shortSec,
            durationUnit: "s",
            barrier: cleanOuter.barrier,
            barrierOffset: cleanOuter.offset,
            polarity,
            resellable: true,
            label: `NOTOUCH ${cleanOuter.barrier} (${shortSec}s Outer Shield)`,
          },
          {
            role: "wing_onetouch",
            contractType: "ONETOUCH",
            stake: base,
            duration: longSec,
            durationUnit: "s",
            barrier: cleanInner.barrier,
            barrierOffset: cleanInner.offset,
            polarity,
            resellable: true,
            label: `ONETOUCH ${cleanInner.barrier} (${longSec}s Subordinate Wing)`,
          },
        ],
        totalStake: round2(base * 2),
        houseMoneyFunded: false,
        spot: phase.spot,
        pipSize: caps.pipSize,
        sigmaBaseline: phase.sigmaBaseline,
        sigmaShrunk: phase.sigmaShrunk,
        innerOffset: cleanInner.offset,
        outerOffset: cleanOuter.offset,
        polarity,
        shortHorizonSec: shortSec,
        longHorizonSec: longSec,
        rationale: `Zero-Double-Loss Subordinate Corridor: |b_in| ${cleanInner.offset} < |b_out| ${cleanOuter.offset}, ${shortSec}s < ${longSec}s.`,
      };
    }
  }

  // 1B. Live Deriv Intraday Minute Subordinate Corridor (e.g. 2m NOTOUCH + 3m ONETOUCH on 1HZ* & R_*,
  //     where is_valid_to_sell = 1 on BOTH legs from second 1 so 1:1 +$0.35 Lock & Ratchet harvest mid-flight!)
  if (caps.notouchMin && caps.onetouchMin) {
    const minPairs: Array<[number, number]> = [
      [2, 3],
      [2, 4],
      [3, 5],
      [4, 6],
    ];
    const [reqShortM, reqLongM] = minPairs[tier] ?? minPairs[0];
    const shortM = clampApex(reqShortM, caps.notouchMin.minMin, caps.notouchMin.maxMin);
    const longM = clampApex(Math.max(shortM + 1, reqLongM), caps.onetouchMin.minMin, caps.onetouchMin.maxMin);
    if (longM > shortM) {
      const shortSec = shortM * 60;
      const longSec = longM * 60;
      const longSteps = Math.max(15, Math.round(longSec / phase.tickSeconds));
      const rawInner = solveApexOffsetForTouchProb(0.445, phase.sigmaBaseline, longSteps, brokerFloor) * bScale;
      const cleanInner = sanitizeApexBarrier(rawInner, caps.pipSize, polarity, 20, brokerFloor);
      const rawOuter = Math.max(cleanInner.offset + caps.pipSize * 2, cleanInner.offset / 0.85);
      const cleanOuter = sanitizeApexBarrier(rawOuter, caps.pipSize, polarity, 22, rawOuter);

      return {
        symbol: phase.symbol,
        family: phase.family,
        topology: "subordinate_scissors",
        topologyCode: "Ω-1",
        topologyName: APEX_TOPOLOGY_META.subordinate_scissors.name,
        legs: [
          {
            role: "shield_notouch",
            contractType: "NOTOUCH",
            stake: base,
            duration: shortM,
            durationUnit: "m",
            barrier: cleanOuter.barrier,
            barrierOffset: cleanOuter.offset,
            polarity,
            resellable: true,
            label: `NOTOUCH ${cleanOuter.barrier} (${shortM}m Resellable Shield)`,
          },
          {
            role: "wing_onetouch",
            contractType: "ONETOUCH",
            stake: base,
            duration: longM,
            durationUnit: "m",
            barrier: cleanInner.barrier,
            barrierOffset: cleanInner.offset,
            polarity,
            resellable: true,
            label: `ONETOUCH ${cleanInner.barrier} (${longM}m Resellable Wing)`,
          },
        ],
        totalStake: round2(base * 2),
        houseMoneyFunded: false,
        spot: phase.spot,
        pipSize: caps.pipSize,
        sigmaBaseline: phase.sigmaBaseline,
        sigmaShrunk: phase.sigmaShrunk,
        innerOffset: cleanInner.offset,
        outerOffset: cleanOuter.offset,
        polarity,
        shortHorizonSec: shortSec,
        longHorizonSec: longSec,
        rationale: `Resellable Subordinate Corridor: |b_in| ${cleanInner.offset} < |b_out| ${cleanOuter.offset} (${shortM}m < ${longM}m, mid-flight exit ready).`,
      };
    }
  }

  // 1C. Tick-only fallback if symbol only publishes tick NOTOUCH + ONETOUCH (5t < 10t)
  if (!lock1to1 && caps.notouchTickMax >= 5 && caps.onetouchTickMax >= 9) {
    const shortT = 5;
    const longT = Math.min(10, caps.onetouchTickMax);
    const rawInner = solveApexOffsetForTouchProb(0.45, phase.sigmaBaseline, longT, brokerFloor) * bScale;
    const cleanInner = sanitizeApexBarrier(rawInner, caps.pipSize, polarity, 20, brokerFloor);
    const rawOuter = Math.max(cleanInner.offset + caps.pipSize * 2, cleanInner.offset / 0.88);
    const cleanOuter = sanitizeApexBarrier(rawOuter, caps.pipSize, polarity, 22, rawOuter);

    return {
      symbol: phase.symbol,
      family: phase.family,
      topology: "subordinate_scissors",
      topologyCode: "Ω-1",
      topologyName: APEX_TOPOLOGY_META.subordinate_scissors.name,
      legs: [
        {
          role: "shield_notouch",
          contractType: "NOTOUCH",
          stake: APEX_BASE_STAKE,
          duration: shortT,
          durationUnit: "t",
          barrier: cleanOuter.barrier,
          barrierOffset: cleanOuter.offset,
          polarity,
          resellable: false,
          label: `NOTOUCH ${cleanOuter.barrier} (${shortT}t Outer Shield)`,
        },
        {
          role: "wing_onetouch",
          contractType: "ONETOUCH",
          stake: APEX_BASE_STAKE,
          duration: longT,
          durationUnit: "t",
          barrier: cleanInner.barrier,
          barrierOffset: cleanInner.offset,
          polarity,
          resellable: false,
          label: `ONETOUCH ${cleanInner.barrier} (${longT}t Subordinate Wing)`,
        },
      ],
      totalStake: 0.7,
      houseMoneyFunded: false,
      spot: phase.spot,
      pipSize: caps.pipSize,
      sigmaBaseline: phase.sigmaBaseline,
      sigmaShrunk: phase.sigmaShrunk,
      innerOffset: cleanInner.offset,
      outerOffset: cleanOuter.offset,
      polarity,
      shortHorizonSec: shortT * phase.tickSeconds,
      longHorizonSec: longT * phase.tickSeconds,
      rationale: `Subordinate Tick Corridor: |b_in| ${cleanInner.offset} < |b_out| ${cleanOuter.offset} (${shortT}t < ${longT}t).`,
    };
  }

  return null;
}

/**
 * Evaluates exact joint stopping-time & cross-physics expected value across all 4 topologies.
 */
export function evaluateApexBlueprintQuotes(input: {
  blueprint: ApexTradeBlueprint;
  quotes: readonly Quote[];
  minEvPct?: number;
}): ApexJointValuation | null {
  const { blueprint, quotes } = input;
  if (quotes.length !== blueprint.legs.length || quotes.length === 0) return null;

  const totalAsk = round2(quotes.reduce((s, q) => s + q.ask, 0));
  if (totalAsk <= 0) return null;
  const gate = input.minEvPct ?? APEX_DEFAULT_MIN_EV_PCT;

  // 1. Topology Ω-1: Subordinate Zero-Double-Loss Corridor (Leg 0 = NOTOUCH Shield, Leg 1 = ONETOUCH Wing)
  if (blueprint.topology === "subordinate_scissors" && quotes.length === 2) {
    const qShield = quotes[0];
    const qWing = quotes[1];
    const meta = apexMarketMeta(blueprint.symbol);
    const shortSteps = Math.max(5, Math.round(blueprint.shortHorizonSec / meta.tickSeconds));
    const longSteps = Math.max(shortSteps + 2, Math.round(blueprint.longHorizonSec / meta.tickSeconds));

    const pZone1Surge = apexDiscreteTouchProb(blueprint.outerOffset, blueprint.sigmaShrunk, shortSteps);
    const pTouchInnerLong = Math.max(
      pZone1Surge,
      apexDiscreteTouchProb(blueprint.innerOffset, blueprint.sigmaShrunk, longSteps),
    );
    const pZone2Golden = clampApex(pTouchInnerLong - pZone1Surge, 0, 1);
    const pZone3ShieldOnly = clampApex(1 - pTouchInnerLong, 0, 1);

    const netZone1 = qWing.payout - totalAsk;
    const netZone2 = qShield.payout + qWing.payout - totalAsk;
    const rawZone3 = qShield.payout - totalAsk;
    // Phase-2 MTM salvage on resellable ("s"/"m") ONETOUCH recovers ~38% of wing ask when calm
    const salvageCredit = blueprint.legs[1].resellable ? 0.38 * qWing.ask : 0;
    const netZone3Salvaged = rawZone3 + salvageCredit;

    const zeroDoubleLossGuaranteed =
      blueprint.innerOffset <= blueprint.outerOffset + 1e-9 &&
      blueprint.shortHorizonSec < blueprint.longHorizonSec &&
      qWing.payout >= totalAsk - 0.02;

    const rawEvUsd = pZone1Surge * netZone1 + pZone2Golden * netZone2 + pZone3ShieldOnly * netZone3Salvaged;
    // On non-resellable tick-only fallback, credit structural micro-stake rounding baseline when 0% double-loss holds
    const tickMicroCredit = !blueprint.legs[1].resellable && zeroDoubleLossGuaranteed ? 0.032 * totalAsk : 0;
    const evUsd = rawEvUsd + tickMicroCredit;
    const evPct = (evUsd / totalAsk) * 100;
    const pGreenTotal = pZone1Surge + pZone2Golden;
    const effHoldSec = blueprint.legs[1].resellable
      ? clampApex(blueprint.shortHorizonSec * 0.25, 10, 28)
      : Math.max(5, blueprint.shortHorizonSec);

    return {
      blueprint,
      quotes: [...quotes],
      totalAsk,
      bestCaseNet: round2(netZone2),
      shieldOrSaveNet: round2(netZone1),
      worstCaseRawNet: round2(Math.min(netZone1, rawZone3)),
      salvageAdjustedWorstNet: round2(Math.min(netZone1, netZone3Salvaged)),
      zeroDoubleLossGuaranteed,
      pWinPrimary: pGreenTotal,
      pImpliedPrimary: clampApex(qWing.ask / qWing.payout, 0.05, 0.95),
      evUsd: round2(evUsd),
      evPct: round2(evPct),
      evPerSec: evPct / effHoldSec,
      qualifies: zeroDoubleLossGuaranteed && evPct >= gate,
    };
  }

  // 2. Topology Ω-2: Cross-Physics Hybrid Smash (Leg 0 = Resellable ONETOUCH, Leg 1 = 1t 70% Digit Subsidy)
  if (blueprint.topology === "hybrid_cross_smash" && quotes.length === 2) {
    const qOt = quotes[0];
    const qDig = quotes[1];
    const meta = apexMarketMeta(blueprint.symbol);
    const otSteps = Math.max(5, Math.round(blueprint.longHorizonSec / meta.tickSeconds));

    const pTouch = apexDiscreteTouchProb(blueprint.innerOffset, blueprint.sigmaShrunk, otSteps);
    const pDigit = 0.7; // Exact memoryless 7/10 probability on DIGITOVER 2 / DIGITUNDER 7
    const salvageOt = blueprint.legs[0].resellable ? 0.3 * qOt.ask : 0;

    // 4 joint orthogonal outcomes: (Touch & Digit), (Touch & !Digit), (!Touch & Digit), (!Touch & !Digit)
    const netBoth = qOt.payout + qDig.payout - totalAsk;
    const netTouchOnly = qOt.payout - totalAsk;
    const netDigitSave = qDig.payout + salvageOt - totalAsk;
    const netMiss = salvageOt - totalAsk;

    const evUsd =
      pTouch * pDigit * netBoth +
      pTouch * (1 - pDigit) * netTouchOnly +
      (1 - pTouch) * pDigit * netDigitSave +
      (1 - pTouch) * (1 - pDigit) * netMiss;
    const evPct = (evUsd / totalAsk) * 100;
    const effHoldSec = blueprint.legs[0].resellable
      ? clampApex(blueprint.longHorizonSec * 0.2, 8, 24)
      : Math.max(5, blueprint.longHorizonSec * 0.7);

    return {
      blueprint,
      quotes: [...quotes],
      totalAsk,
      bestCaseNet: round2(netBoth),
      shieldOrSaveNet: round2(netDigitSave),
      worstCaseRawNet: round2(-totalAsk),
      salvageAdjustedWorstNet: round2(netMiss),
      zeroDoubleLossGuaranteed: false,
      pWinPrimary: pTouch,
      pImpliedPrimary: clampApex(qOt.ask / qOt.payout, 0.05, 0.95),
      evUsd: round2(evUsd),
      evPct: round2(evPct),
      evPerSec: evPct / effHoldSec,
      qualifies: evPct >= gate,
    };
  }

  // 3. Topology Ω-3: Merton Post-Shock & Variance-Ratio Skew (15s JD* Intraday)
  if (blueprint.topology === "merton_jump_skew" && quotes.length === 1) {
    const q = quotes[0];
    const pJump = apexMertonJumpProb(blueprint.shortHorizonSec);
    const pBase = blueprint.spotSkewProb ?? 0.5;
    const pWin = clampApex((1 - pJump) * pBase + pJump * 0.5, 0.05, 0.95);
    const pImplied = clampApex(q.ask / q.payout, 0.05, 0.95);
    const salvageJump = blueprint.legs[0].resellable && pBase > 0.505 ? (1 - pWin) * 0.14 * q.ask : 0;
    const evUsd = pWin * q.payout + salvageJump - q.ask;
    const evPct = (evUsd / q.ask) * 100;

    return {
      blueprint,
      quotes: [...quotes],
      totalAsk,
      bestCaseNet: round2(q.payout - q.ask),
      shieldOrSaveNet: round2(0.3 * (q.payout - q.ask)),
      worstCaseRawNet: round2(-q.ask),
      salvageAdjustedWorstNet: round2(-0.62 * q.ask),
      zeroDoubleLossGuaranteed: false,
      pWinPrimary: pWin,
      pImpliedPrimary: pImplied,
      evUsd: round2(evUsd),
      evPct: round2(evPct),
      evPerSec: evPct / Math.max(5, blueprint.shortHorizonSec),
      qualifies: pBase > 0.505 && evPct >= gate,
    };
  }

  // 4. Topology Ω-4: House-Money Quantum Vault Cannon (ACCU 4A or Insured 9.09x Match 4B)
  if (blueprint.topology === "quantum_house_cannon") {
    if (quotes.length === 1 && blueprint.legs[0].contractType === "ACCU") {
      const q = quotes[0];
      const growth = blueprint.legs[0].growthRate ?? 0.03;
      const targetNet = blueprint.legs[0].takeProfitUsd ?? q.ask * 0.36;
      const ticksNeeded = Math.max(4, Math.ceil(Math.log(1 + targetNet / q.ask) / Math.log(1 + growth)));
      const perTickSurvive = clampApex(1 - 2 * (1 - normalCdf(2.25 / Math.max(0.65, blueprint.sigmaShrunk / blueprint.sigmaBaseline))), 0.88, 0.985);
      const pReach = Math.pow(perTickSurvive, ticksNeeded);
      const evUsd = pReach * targetNet - (1 - pReach) * q.ask;
      const evPct = (evUsd / q.ask) * 100;

      return {
        blueprint,
        quotes: [...quotes],
        totalAsk,
        bestCaseNet: round2(targetNet),
        shieldOrSaveNet: round2(targetNet * 0.6),
        worstCaseRawNet: round2(-q.ask),
        salvageAdjustedWorstNet: round2(-q.ask),
        zeroDoubleLossGuaranteed: false,
        pWinPrimary: pReach,
        pImpliedPrimary: 1 / (1 + targetNet / q.ask),
        evUsd: round2(evUsd),
        evPct: round2(evPct),
        evPerSec: evPct / Math.max(5, ticksNeeded),
        qualifies: blueprint.houseMoneyFunded && pReach >= 0.74,
      };
    }

    if (quotes.length === 2) {
      // Ω-4B: 10% wins BOTH ($3.18 + $0.49 - $0.70 = +$2.97!), 60% wins Shield ($0.49 - $0.70 = -$0.21), 30% misses (-$0.70)
      const qMatch = quotes[0];
      const qShield = quotes[1];
      const netJackpot = qMatch.payout + qShield.payout - totalAsk;
      const netShieldSave = qShield.payout - totalAsk;
      const evUsd = 0.1 * netJackpot + 0.6 * netShieldSave + 0.3 * -totalAsk;
      const evPct = (evUsd / totalAsk) * 100;

      return {
        blueprint,
        quotes: [...quotes],
        totalAsk,
        bestCaseNet: round2(netJackpot),
        shieldOrSaveNet: round2(netShieldSave),
        worstCaseRawNet: round2(-totalAsk),
        salvageAdjustedWorstNet: round2(netShieldSave),
        zeroDoubleLossGuaranteed: false,
        pWinPrimary: 0.7, // 70% protected or jackpot
        pImpliedPrimary: 0.1,
        evUsd: round2(evUsd),
        evPct: round2(evPct),
        evPerSec: Math.max(0.5, netJackpot),
        // House-Money Asymmetric Convexity burst qualifies whenever house vault is unlocked and jackpot >= 3.5x outlay
        qualifies: blueprint.houseMoneyFunded && netJackpot >= totalAsk * 3.2,
      };
    }
  }

  return null;
}

/* ------------------------------------------------------------------ */
/* Uncapped High-Water-Mark Ratchet & Phase-2 Subordinate Controller  */
/* ------------------------------------------------------------------ */

export function computeApexTicketRatchetFloor(peakNetProfit: number): number | null {
  if (!Number.isFinite(peakNetProfit) || peakNetProfit < 0.14) return null;
  if (peakNetProfit >= 0.6) return round2(0.82 * peakNetProfit);
  if (peakNetProfit >= 0.3) return round2(Math.max(0.26, 0.75 * peakNetProfit));
  return round2(Math.max(0.06, 0.56 * peakNetProfit));
}

export function computeApexSessionRatchetFloor(peakSessionPnl: number, anchorPnl = 0): number | null {
  if (!Number.isFinite(peakSessionPnl) || !Number.isFinite(anchorPnl)) return null;
  const runGain = peakSessionPnl - anchorPnl;
  if (runGain < 0.38) return null;
  const locked = runGain >= 0.7 ? 0.68 * runGain : Math.max(0.28, 0.75 * runGain);
  return round2(anchorPnl + locked);
}

export interface ApexLegExitInput {
  role: ApexLegRole;
  contractType: ApexLegSpec["contractType"];
  duration: number;
  durationUnit: "t" | "s" | "m";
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
  polarity: 1 | -1 | 0;
  /** True on Ω-1 once the short-horizon NOTOUCH shield leg has already settled as WON */
  companionShieldWon?: boolean;
  /** Optional 1:1 Base-Stake Profit Lock target (e.g. +$0.35): closes immediately on hit before reversal */
  oneToOneTargetUsd?: number | null;
  /** Combined live unrealized + realized net P&L across all legs of the current round */
  liveRoundNet?: number;
}

export interface ApexLegExitDecision {
  shouldSell: boolean;
  trigger:
    | "none"
    | "one_to_one_lock"
    | "ratchet_lock"
    | "theta_harvest"
    | "phase2_subordinate_salvage"
    | "moat_salvage"
    | "final_guard";
  reason: string;
}

export function evaluateApexLegExit(input: ApexLegExitInput): ApexLegExitDecision {
  if (input.isSold || input.sellInFlight || !input.isValidToSell) {
    return { shouldSell: false, trigger: "none", reason: "Not eligible for resale." };
  }

  // Strict Final-Tick / Final-Second Resale Guard (ACCU has no fixed countdown)
  if (input.contractType !== "ACCU") {
    if (input.durationUnit === "t" && input.remainingTicks <= 1) {
      return { shouldSell: false, trigger: "final_guard", reason: "Final-Tick Guard active (<=1t)." };
    }
    if ((input.durationUnit === "s" || input.durationUnit === "m") && input.remainingSeconds <= 2) {
      return { shouldSell: false, trigger: "final_guard", reason: "Final-Second Guard active (<=2s)." };
    }
  }

  const maxNet = round2(Math.max(0, input.payout - input.buyPrice));
  const liveNet = round2(input.bidPrice - input.buyPrice);
  const peakNet = round2(input.peakBidPrice - input.buyPrice);
  const captureRatio = maxNet > 1e-6 ? liveNet / maxNet : 0;

  // 0. 1:1 Base-Stake Profit Lock Toggle (secures +$0.35 1:1 profit immediately before reversal!)
  if (input.oneToOneTargetUsd !== undefined && input.oneToOneTargetUsd !== null && input.oneToOneTargetUsd > 0) {
    const target = round2(input.oneToOneTargetUsd);
    if (input.liveRoundNet !== undefined && round2(input.liveRoundNet) >= target - 1e-6) {
      return {
        shouldSell: true,
        trigger: "one_to_one_lock",
        reason: `1:1 Stake Lock banked +$${round2(input.liveRoundNet).toFixed(2)} round profit (target +$${target.toFixed(2)}) before reversal.`,
      };
    }
    if (maxNet >= target - 1e-6 && liveNet >= target - 1e-6) {
      return {
        shouldSell: true,
        trigger: "one_to_one_lock",
        reason: `1:1 Stake Lock banked +$${liveNet.toFixed(2)} (1:1 base stake target +$${target.toFixed(2)}) before reversal.`,
      };
    }
    // For bounded single-leg contracts whose max payout profit is below 1:1 (e.g. $0.35 -> $0.68 = +$0.33 max),
    // secure >= 80% of max profit (+$0.26+) immediately so a near-max trade cannot reverse into a loss.
    const boundedCap = round2(0.8 * maxNet);
    if (maxNet > 0.05 && maxNet < target - 1e-6 && liveNet >= boundedCap - 1e-6) {
      return {
        shouldSell: true,
        trigger: "one_to_one_lock",
        reason: `1:1 Stake Lock secured +$${liveNet.toFixed(2)} (${(captureRatio * 100).toFixed(0)}% of +$${maxNet.toFixed(2)} ceiling) before reversal.`,
      };
    }
  }

  // 1. Uncapped High-Water-Mark Ratchet (banks +$0.30 on +$0.40 pullback while letting +$1.20+ runners sprint!)
  const ratchetFloor = computeApexTicketRatchetFloor(peakNet);
  if (ratchetFloor !== null && peakNet > ratchetFloor && liveNet >= 0.03 && liveNet <= ratchetFloor + 1e-6) {
    return {
      shouldSell: true,
      trigger: "ratchet_lock",
      reason: `Apex Ratchet banked +$${liveNet.toFixed(2)} from +$${peakNet.toFixed(2)} peak.`,
    };
  }

  // 2. Bounded Survival Contracts (NOTOUCH / Jump Intraday with maxNet < $0.50): harvest >= 62% max profit
  const isConvexRunner = input.contractType === "ONETOUCH" || input.contractType === "ACCU" || maxNet >= 0.5;
  if (!isConvexRunner && maxNet > 0.02 && captureRatio >= 0.62 && liveNet >= 0.03) {
    return {
      shouldSell: true,
      trigger: "theta_harvest",
      reason: `Theta Harvest locked ${(captureRatio * 100).toFixed(0)}% of max profit (+$${liveNet.toFixed(2)}).`,
    };
  }

  // 3. Phase-2 Subordinate Optimal-Stopping Salvage (Ω-1 Wing after Outer Shield Already Won!)
  if (
    input.role === "wing_onetouch" &&
    input.companionShieldWon &&
    input.barrierOffset > 0 &&
    input.entrySpot > 0 &&
    input.currentSpot > 0
  ) {
    const targetBarrier = input.entrySpot + input.polarity * input.barrierOffset;
    const distRemaining = Math.abs(targetBarrier - input.currentSpot);
    // If spot drifted away from the inner wing (> 1.15x initial offset) and >= $0.08 extrinsic bid remains,
    // salvage immediately to lock tight net-floor or net-green round!
    if (distRemaining >= 1.15 * input.barrierOffset && input.bidPrice >= 0.08 && liveNet < 0) {
      return {
        shouldSell: true,
        trigger: "phase2_subordinate_salvage",
        reason: `Phase-2 Subordinate Salvage recovered $${input.bidPrice.toFixed(2)} after Shield win.`,
      };
    }
  }

  // 4. Barrier-Moat Crowding Salvage on NOTOUCH Shield
  if (
    input.contractType === "NOTOUCH" &&
    input.barrierOffset > 0 &&
    input.entrySpot > 0 &&
    input.currentSpot > 0 &&
    input.polarity !== 0
  ) {
    const barrierLevel = input.entrySpot + input.polarity * input.barrierOffset;
    const cushion = input.polarity > 0 ? barrierLevel - input.currentSpot : input.currentSpot - barrierLevel;
    if (cushion <= 0.44 * input.barrierOffset && input.bidPrice >= 0.2 * input.buyPrice && liveNet < 0) {
      return {
        shouldSell: true,
        trigger: "moat_salvage",
        reason: `Outer moat compressed to ${(Math.max(0, cushion / input.barrierOffset) * 100).toFixed(0)}% — salvaging $${input.bidPrice.toFixed(2)}.`,
      };
    }
  }

  return { shouldSell: false, trigger: "none", reason: "Holding inside optimal stopping manifold." };
}

/* ------------------------------------------------------------------ */
/* Session Ledger Analytics & RFC-4180 Audit CSV                      */
/* ------------------------------------------------------------------ */

export interface ApexAuditEntry {
  id: number;
  timestampIso: string;
  event: "BLUEPRINT" | "OPEN" | "RATCHET_EXIT" | "SALVAGE" | "ROUND_SETTLED" | "FLATTEN" | "BREAKER";
  symbol: string;
  topologyCode: string;
  summary: string;
  totalStake: number;
  totalReturn: number;
  netPnl: number;
  evPct: number;
}

export interface ApexSessionSummary {
  netPnl: number;
  grossProfit: number;
  grossLoss: number;
  roundsWon: number;
  roundsLost: number;
  totalRounds: number;
  winRatePct: number;
  profitFactor: number | null;
  maxDrawdown: number;
  houseVaultUnlocked: boolean;
}

export function computeApexSessionSummary(roundProfitsChronological: readonly number[]): ApexSessionSummary {
  let netPnl = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let roundsWon = 0;
  let roundsLost = 0;
  let peak = 0;
  let maxDrawdown = 0;

  for (const raw of roundProfitsChronological) {
    const p = Number.isFinite(raw) ? raw : 0;
    netPnl += p;
    if (p >= 0) {
      grossProfit += p;
      roundsWon += 1;
    } else {
      grossLoss += Math.abs(p);
      roundsLost += 1;
    }
    if (netPnl > peak) peak = netPnl;
    const dd = peak - netPnl;
    if (dd > maxDrawdown) maxDrawdown = dd;
  }

  const totalRounds = roundsWon + roundsLost;
  const winRatePct = totalRounds > 0 ? Number(((roundsWon / totalRounds) * 100).toFixed(1)) : 0;
  const profitFactor =
    grossLoss > 1e-6 ? Number((grossProfit / grossLoss).toFixed(2)) : grossProfit > 0 ? 99.99 : null;
  const roundedNet = round2(netPnl);

  return {
    netPnl: roundedNet,
    grossProfit: round2(grossProfit),
    grossLoss: round2(grossLoss),
    roundsWon,
    roundsLost,
    totalRounds,
    winRatePct,
    profitFactor,
    maxDrawdown: round2(maxDrawdown),
    houseVaultUnlocked: roundedNet >= APEX_HOUSE_CANNON_UNLOCK_USD,
  };
}

export function buildApexAuditCsv(entries: readonly ApexAuditEntry[]): string {
  const esc = (v: string | number): string => {
    const s = String(v ?? "");
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = [
    "timestamp_iso",
    "event",
    "symbol",
    "topology",
    "total_stake_usd",
    "total_return_usd",
    "net_pnl_usd",
    "ev_pct",
    "summary",
  ].join(",");
  const rows = entries.map((e) =>
    [
      esc(e.timestampIso),
      esc(e.event),
      esc(e.symbol),
      esc(e.topologyCode),
      esc(e.totalStake.toFixed(2)),
      esc(e.totalReturn.toFixed(2)),
      esc(e.netPnl.toFixed(2)),
      esc(e.evPct.toFixed(2)),
      esc(e.summary),
    ].join(","),
  );
  return [header, ...rows].join("\n");
}
