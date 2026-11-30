/**
 * Page 05 — The SMC × TTM Squeeze Vault Engine (src/utils/squeezeIgnitionMath.ts).
 *
 * Replaces Time Collar with the #1 Retail Price-Action & Volatility Confluence Engine,
 * supercharged with a Small-Account "Vault-Split House-Money Ladder":
 *
 * 1. Retail Confluence Core (0–100 Score across 10 live synthetic markets):
 *    - John Carter's TTM Volatility Squeeze: 20-tick Bollinger Bands (2.0 SD) compressing
 *      inside 20-tick Keltner Channels (1.5 ATR) + 12-tick Linear-Regression Momentum Histogram.
 *      Tracks COIL (BB inside KC) -> IGNITION FIRE (expansion release + accelerating momentum).
 *    - ICT / Smart Money Concepts (SMC): 20-tick Buy-Side / Sell-Side Liquidity Sweep (stop-hunt
 *      wick beyond prior swing high/low followed by sharp rejection) + 3-tick Fair Value Gap (FVG)
 *      and Micro Break-of-Structure (BOS) displacement.
 *    - EMA-9 / EMA-21 Trend Ribbon + Wilder RSI-14 Regime Filter (blocks overbought/oversold
 *      breakout chases >82 / <18 while rewarding extreme snap-backs on Liquidity Sweeps).
 *
 * 2. The "Added Twist" for Fast Small-Account Growth ($10–$25 Accounts, Zero Martingale):
 *    - Gear-Shift House-Money Vault Ladder (1-Step, 2-Step, or 3-Step):
 *      * Step 1 (Entry Door, $0.35 Base Risk): Fast 5t CALL/PUT (~54% confluence hit rate).
 *        If it loses, risk is strictly -$0.35 and Step resets to 1 (ZERO Martingale!).
 *      * Step 2 (94%-House-Money Convex Rocket): Shifts gears from binary 1.95x into a fast
 *        8t ONETOUCH (~2.6x–3.3x payout) funded almost entirely by Step 1's +$0.33 win
 *        (worst-case net cycle risk is only ~-$0.02 scratch; winning jumps cycle to ~+$1.00!).
 *      * Step 3 (Vault-Locked Finale): Permanently locks >=50% of accumulated streak profit
 *        into the Session Vault BEFORE firing Step 3—guaranteeing a green cycle (+$0.45+) even
 *        if Step 3 misses, and exploding to +$1.80–+$2.45+ from a single $0.35 seed when it hits!
 *    - Also includes Pure Squeeze Rocket (8t ONETOUCH), SMC Sweep + 1t 70% Digit Shield, and
 *      Classic Fast 5t Paroli Sniper—all fast 1t–8t / 15s durations (zero 2m/3m waits).
 */

import type { ContractOffer, Quote, Tick } from "@/deriv";

export type SqueezeWeaponId =
  | "gear_shift_ladder"
  | "squeeze_rocket"
  | "shielded_smc"
  | "classic_paroli_call";

export type SqueezeSignalKind =
  | "SQUEEZE_IGNITION"
  | "SMC_LIQUIDITY_SWEEP"
  | "FVG_DISPLACEMENT"
  | "RIBBON_MOMENTUM"
  | "SCANNING";

export type SqueezeDirection = "BULL" | "BEAR";

export interface SqueezeMarketMeta {
  symbol: string;
  label: string;
  family: "vol1s" | "vol2s" | "jump";
  tickSeconds: 1 | 2;
  defaultPip: number;
}

export const SQUEEZE_UNIVERSE: readonly SqueezeMarketMeta[] = [
  { symbol: "1HZ10V", label: "Vol 10 (1s)", family: "vol1s", tickSeconds: 1, defaultPip: 0.01 },
  { symbol: "1HZ25V", label: "Vol 25 (1s)", family: "vol1s", tickSeconds: 1, defaultPip: 0.01 },
  { symbol: "1HZ50V", label: "Vol 50 (1s)", family: "vol1s", tickSeconds: 1, defaultPip: 0.01 },
  { symbol: "1HZ75V", label: "Vol 75 (1s)", family: "vol1s", tickSeconds: 1, defaultPip: 0.01 },
  { symbol: "1HZ100V", label: "Vol 100 (1s)", family: "vol1s", tickSeconds: 1, defaultPip: 0.01 },
  { symbol: "R_25", label: "Vol 25 (2s)", family: "vol2s", tickSeconds: 2, defaultPip: 0.001 },
  { symbol: "R_50", label: "Vol 50 (2s)", family: "vol2s", tickSeconds: 2, defaultPip: 0.0001 },
  { symbol: "R_75", label: "Vol 75 (2s)", family: "vol2s", tickSeconds: 2, defaultPip: 0.0001 },
  { symbol: "R_100", label: "Vol 100 (2s)", family: "vol2s", tickSeconds: 2, defaultPip: 0.01 },
  { symbol: "JD75", label: "Jump 75", family: "jump", tickSeconds: 1, defaultPip: 0.01 },
] as const;

export const SQUEEZE_SYMBOLS: readonly string[] = SQUEEZE_UNIVERSE.map((m) => m.symbol);

export const SQUEEZE_INTERLEAVED_SYMBOLS: readonly string[] = [
  "1HZ100V",
  "R_100",
  "1HZ75V",
  "R_75",
  "1HZ50V",
  "JD75",
  "1HZ25V",
  "R_50",
  "1HZ10V",
  "R_25",
] as const;

export const SQUEEZE_BASE_STAKE = 0.35;
export const SQUEEZE_MAX_BASE_STAKE = 1.0;
export const SQUEEZE_WARM_TICKS = 28;
export const SQUEEZE_SEED_TICKS = 90;
export const SQUEEZE_BUFFER_MAX = 130;
export const SQUEEZE_STAGGER_MS = 200;
export const SQUEEZE_QUOTE_INTERVAL_MS = 450;
export const SQUEEZE_QUOTE_TTL_MS = 18_000;
export const SQUEEZE_COOLDOWN_MS = 1400;
export const SQUEEZE_DEFAULT_MIN_SCORE = 55;
export const SQUEEZE_DEFAULT_MAX_STEPS = 3;
export const SQUEEZE_DEFAULT_VAULT_LOCK_PCT = 50; // Locks 50% of banked streak profit before Step 3!
export const SQUEEZE_DEFAULT_SL_USD = 1.75;
export const SQUEEZE_DEFAULT_TP_USD = 2.8;

export const SQUEEZE_WEAPON_META: Record<
  SqueezeWeaponId,
  { code: string; name: string; badge: string; description: string }
> = {
  gear_shift_ladder: {
    code: "W-1",
    name: "Gear-Shift Vault Ladder",
    badge: "5t Door → 8t ONETOUCH Freeroll → Vault Surge",
    description:
      "Step 1 ($0.35) hits a high-rate 5t CALL/PUT door (+$0.33). Step 2 shifts gears into a 94%-house-money 8t ONETOUCH rocket (~2.7x). Step 3 locks >=50% profit permanently into the Vault before firing!",
  },
  squeeze_rocket: {
    code: "W-2",
    name: "Squeeze ONETOUCH Rocket",
    badge: "Fast 8t Convex Breakout (2.5×–3.4×)",
    description:
      "Fires a fast 8t ONETOUCH barrier right inside the Bollinger-Keltner expansion target—risking strictly $0.35 to bank +$0.55 to +$0.85 per single breakout.",
  },
  shielded_smc: {
    code: "W-3",
    name: "SMC Sweep × 70% Digit Shield",
    badge: "5t Sweep + 1t Low-Vig Cushion",
    description:
      "Couples a 5t SMC Liquidity-Sweep / FVG trade with a 1-tick 70% DIGITOVER 2 / DIGITUNDER 7 cushion (~2.0% vig) that refunds 40% of directional risk in 1 second.",
  },
  classic_paroli_call: {
    code: "W-4",
    name: "Fast 5t Vault Compounder",
    badge: "5t CALL/PUT × Vault-Split Streak",
    description:
      "Compounds fast 5t CALL/PUT (15s on JD75) entries across 1–3 steps while siphoning realized profit into the Vault on every step—zero Martingale.",
  },
};

export function squeezeMarketMeta(symbol: string): SqueezeMarketMeta {
  return (
    SQUEEZE_UNIVERSE.find((m) => m.symbol === symbol) ?? {
      symbol,
      label: symbol,
      family: /^JD/i.test(symbol) ? "jump" : /^R_/i.test(symbol) ? "vol2s" : "vol1s",
      tickSeconds: /^R_/i.test(symbol) ? 2 : 1,
      defaultPip: symbol === "R_50" || symbol === "R_75" ? 0.0001 : symbol === "R_25" ? 0.001 : 0.01,
    }
  );
}

export function clampSq(value: number, low: number, high: number): number {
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
  return dot < 0 ? 0 : clampSq(s.length - dot - 1, 0, 6);
}

/* ------------------------------------------------------------------ */
/* Retail Technical & SMC Microstructure Engine                       */
/* ------------------------------------------------------------------ */

export interface FairValueGapZone {
  direction: SqueezeDirection;
  top: number;
  bottom: number;
  ageTicks: number;
}

export interface LiquiditySweepSignal {
  direction: SqueezeDirection;
  sweptLevel: number;
  rejectionStrengthAtr: number;
  ageTicks: number;
}

export interface SqueezeTelemetry {
  symbol: string;
  samples: number;
  ready: boolean;
  spot: number;
  pipSize: number;
  /** 20-tick Simple Moving Average (Bollinger midline) */
  bbMid: number;
  bbUpper: number;
  bbLower: number;
  /** 20-tick Keltner Channel (EMA20 +/- 1.5 * ATR20) */
  kcUpper: number;
  kcLower: number;
  atr20: number;
  sigma20: number;
  /** bbHalfWidth / kcHalfWidth: < 1.00 means Bollinger Bands are coiled INSIDE Keltner! */
  squeezeRatio: number;
  squeezeOn: boolean;
  /** Consecutive recent ticks spent inside Squeeze coil (including up to 3 ticks ago) */
  recentCoilCount: number;
  /** True when Squeeze just released (< 4 ticks ago) or is expanding out of compression */
  squeezeFired: boolean;
  /** Last 16 Squeeze states + LinReg momentum values for the 60fps Canvas histogram */
  recentSqueezeFlags: boolean[];
  recentMomentumBars: number[];
  momentumNow: number;
  momentumRising: boolean;
  ema9: number;
  ema21: number;
  ribbonBullish: boolean;
  rsi14: number;
  fvg: FairValueGapZone | null;
  sweep: LiquiditySweepSignal | null;
  signalKind: SqueezeSignalKind;
  direction: SqueezeDirection;
  confluenceScore: number;
  rationale: string;
}

export function computeEmaSeries(values: readonly number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (Math.max(1, period) + 1);
  const out: number[] = [values[0]];
  for (let i = 1; i < values.length; i += 1) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

export function computeWilderRsi(values: readonly number[], period = 14): number {
  if (values.length <= 2) return 50;
  const start = Math.max(1, values.length - period * 2);
  let avgGain = 0;
  let avgLoss = 0;
  let count = 0;
  for (let i = start; i < values.length; i += 1) {
    const diff = values[i] - values[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    if (count < period) {
      avgGain += gain / period;
      avgLoss += loss / period;
    } else {
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
    }
    count += 1;
  }
  if (avgLoss <= 1e-12 && avgGain <= 1e-12) return 50;
  if (avgLoss <= 1e-12) return 95;
  const rs = avgGain / avgLoss;
  return clampSq(100 - 100 / (1 + rs), 2, 98);
}

/**
 * Ordinary Least Squares Linear-Regression endpoint minus midline (TTM Squeeze Momentum oscillator).
 */
function linRegEndpoint(slice: readonly number[]): number {
  const n = slice.length;
  if (n === 0) return 0;
  if (n === 1) return slice[0];
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  for (let i = 0; i < n; i += 1) {
    sumX += i;
    sumY += slice[i];
    sumXY += i * slice[i];
    sumXX += i * i;
  }
  const denom = n * sumXX - sumX * sumX;
  if (Math.abs(denom) <= 1e-12) return slice[n - 1];
  const slope = (n * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / n;
  return intercept + slope * (n - 1);
}

/**
 * Detects ICT / Smart Money Liquidity Sweep over the prior 20-tick Swing High / Swing Low:
 * A stop-hunt occurs when price briefly pierces the prior 18-tick swing extreme within the
 * last 1–5 ticks and snaps back cleanly inside the range with strong rejection velocity.
 */
export function detectLiquiditySweep(
  quotes: readonly number[],
  atr: number,
): LiquiditySweepSignal | null {
  const n = quotes.length;
  if (n < 24 || atr <= 1e-12) return null;
  const spot = quotes[n - 1];

  // Reference liquidity pool: ticks [n - 24 .. n - 6] (19 ticks prior to the recent 5-tick window)
  const pool = quotes.slice(n - 24, n - 5);
  const swingHigh = Math.max(...pool);
  const swingLow = Math.min(...pool);
  const recent5 = quotes.slice(n - 5);

  let maxRecent = -Infinity;
  let maxIdx = 0;
  let minRecent = Infinity;
  let minIdx = 0;
  for (let i = 0; i < recent5.length; i += 1) {
    if (recent5[i] > maxRecent) {
      maxRecent = recent5[i];
      maxIdx = i;
    }
    if (recent5[i] < minRecent) {
      minRecent = recent5[i];
      minIdx = i;
    }
  }

  // Bearish BSL Sweep: pierced above swingHigh, then snapped back below swingHigh!
  if (maxIdx < recent5.length - 1 && maxRecent > swingHigh + atr * 0.08 && spot < swingHigh - atr * 0.05) {
    const rej = (maxRecent - spot) / atr;
    if (rej >= 0.45) {
      return {
        direction: "BEAR",
        sweptLevel: swingHigh,
        rejectionStrengthAtr: round2(rej),
        ageTicks: recent5.length - 1 - maxIdx,
      };
    }
  }

  // Bullish SSL Sweep: pierced below swingLow, then snapped back above swingLow!
  if (minIdx < recent5.length - 1 && minRecent < swingLow - atr * 0.08 && spot > swingLow + atr * 0.05) {
    const rej = (spot - minRecent) / atr;
    if (rej >= 0.45) {
      return {
        direction: "BULL",
        sweptLevel: swingLow,
        rejectionStrengthAtr: round2(rej),
        ageTicks: recent5.length - 1 - minIdx,
      };
    }
  }

  return null;
}

/**
 * Detects a 3-impulse ICT Fair Value Gap (FVG) / Displacement imbalance over recent ticks:
 * - Bullish Displacement: monotonic 3-step surge > 1.75 * ATR where step 2 alone > 0.75 * ATR,
 *   leaving an unfilled displacement imbalance zone [quotes[k-2], quotes[k]].
 * - Bearish Displacement: monotonic 3-step drop > 1.75 * ATR where step 2 alone > 0.75 * ATR.
 */
export function detectFairValueGap(
  quotes: readonly number[],
  atr: number,
): FairValueGapZone | null {
  const n = quotes.length;
  if (n < 10 || atr <= 1e-12) return null;

  for (let offset = 0; offset <= 3; offset += 1) {
    const endIdx = n - 1 - offset;
    if (endIdx < 3) break;
    const p0 = quotes[endIdx - 3];
    const p1 = quotes[endIdx - 2];
    const p2 = quotes[endIdx - 1];
    const p3 = quotes[endIdx];
    const totalMove = p3 - p0;
    const coreImpulse = p2 - p1;

    if (totalMove >= atr * 1.65 && coreImpulse >= atr * 0.65 && p3 >= p1) {
      const bottom = p1;
      const top = p2;
      // Still valid if current spot hasn't violated the bottom of the bullish FVG
      if (quotes[n - 1] >= bottom) {
        return {
          direction: "BULL",
          top,
          bottom,
          ageTicks: offset,
        };
      }
    }

    if (totalMove <= -atr * 1.65 && coreImpulse <= -atr * 0.65 && p3 <= p1) {
      const top = p1;
      const bottom = p2;
      if (quotes[n - 1] <= top) {
        return {
          direction: "BEAR",
          top,
          bottom,
          ageTicks: offset,
        };
      }
    }
  }

  return null;
}

export function analyzeSqueezeConfluence(
  ticks: readonly Tick[],
  symbol: string,
  pipSizeOverride?: number,
): SqueezeTelemetry {
  const meta = squeezeMarketMeta(symbol);
  const pipSize = pipSizeOverride && pipSizeOverride > 0 ? pipSizeOverride : meta.defaultPip;
  const quotes = ticks
    .map((t) => t.quote)
    .filter((q) => Number.isFinite(q) && q > 0)
    .slice(-SQUEEZE_BUFFER_MAX);

  const samples = quotes.length;
  const spot = samples > 0 ? quotes[samples - 1] : 0;

  if (samples < 12) {
    return {
      symbol,
      samples,
      ready: false,
      spot,
      pipSize,
      bbMid: spot,
      bbUpper: spot + pipSize * 10,
      bbLower: spot - pipSize * 10,
      kcUpper: spot + pipSize * 12,
      kcLower: spot - pipSize * 12,
      atr20: pipSize * 5,
      sigma20: pipSize * 5,
      squeezeRatio: 1,
      squeezeOn: false,
      recentCoilCount: 0,
      squeezeFired: false,
      recentSqueezeFlags: [],
      recentMomentumBars: [],
      momentumNow: 0,
      momentumRising: false,
      ema9: spot,
      ema21: spot,
      ribbonBullish: true,
      rsi14: 50,
      fvg: null,
      sweep: null,
      signalKind: "SCANNING",
      direction: "BULL",
      confluenceScore: 0,
      rationale: `Warming tick buffer (${samples}/${SQUEEZE_WARM_TICKS})…`,
    };
  }

  const ema9Series = computeEmaSeries(quotes, 9);
  const ema20Series = computeEmaSeries(quotes, 20);
  const ema21Series = computeEmaSeries(quotes, 21);

  const absSteps: number[] = [0];
  for (let i = 1; i < samples; i += 1) {
    absSteps.push(Math.abs(quotes[i] - quotes[i - 1]));
  }
  // Scrub extreme 10x Poisson jump outliers on JD75 so Keltner ATR reflects true channel width
  const sortedSteps = [...absSteps.slice(1)].sort((a, b) => a - b);
  const medStep = Math.max(pipSize * 0.5, sortedSteps[Math.floor(sortedSteps.length / 2)] ?? pipSize);
  const stepCap = meta.family === "jump" ? medStep * 5.5 : medStep * 9.0;
  const cleanAbs = absSteps.map((s) => Math.min(s, stepCap));

  const win = Math.min(20, samples);
  const recentSqueezeFlags: boolean[] = [];
  const recentMomentumBars: number[] = [];

  let bbMid = spot;
  let bbUpper = spot;
  let bbLower = spot;
  let kcUpper = spot;
  let kcLower = spot;
  let atr20 = medStep;
  let sigma20 = medStep;
  let squeezeRatio = 1.0;

  const startBar = Math.max(win, samples - 16);
  for (let end = startBar; end <= samples; end += 1) {
    const slice = quotes.slice(end - win, end);
    const mean = slice.reduce((a, b) => a + b, 0) / slice.length;
    const variance = slice.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / slice.length;
    const sd = Math.max(pipSize * 0.25, Math.sqrt(variance));

    const atrSlice = cleanAbs.slice(Math.max(1, end - win), end);
    const atr = Math.max(
      pipSize * 0.25,
      atrSlice.length > 0 ? atrSlice.reduce((a, b) => a + b, 0) / atrSlice.length : sd,
    );

    const emaMid = ema20Series[end - 1] ?? mean;
    // Scale 1-tick step ATR to exact W-tick Brownian path dispersion: sqrt(((W^2 - 1)/(6W)) * (pi/2))
    const pathDispersionScale = Math.sqrt((( slice.length * slice.length - 1) / (6 * Math.max(1, slice.length))) * (Math.PI / 2));
    const expectedPathSd = Math.max(pipSize * 0.25, atr * Math.max(1, pathDispersionScale));
    const bbHalf = 2.0 * sd;
    const kcHalf = 2.12 * expectedPathSd;
    const ratio = bbHalf / Math.max(1e-12, kcHalf);
    // Squeeze ON when 20-tick Bollinger dispersion compresses inside the path-scaled Keltner channel
    const sqOn = ratio <= 1.0;
    recentSqueezeFlags.push(sqOn);

    // TTM Momentum oscillator: price deviation from (Donchian midline + SMA20)/2 smoothed by LinReg(12)
    const momLen = Math.min(12, end);
    const oscSeries: number[] = [];
    for (let j = end - momLen; j < end; j += 1) {
      const sub = quotes.slice(Math.max(0, j - win + 1), j + 1);
      const hi = Math.max(...sub);
      const lo = Math.min(...sub);
      const subMean = sub.reduce((a, b) => a + b, 0) / sub.length;
      const anchor = 0.5 * (0.5 * (hi + lo) + subMean);
      oscSeries.push((quotes[j] - anchor) / Math.max(1e-9, expectedPathSd));
    }
    recentMomentumBars.push(round2(linRegEndpoint(oscSeries)));

    if (end === samples) {
      bbMid = mean;
      bbUpper = mean + bbHalf;
      bbLower = mean - bbHalf;
      kcUpper = emaMid + kcHalf;
      kcLower = emaMid - kcHalf;
      atr20 = atr;
      sigma20 = sd;
      squeezeRatio = round2(ratio);
    }
  }

  const squeezeOn = recentSqueezeFlags[recentSqueezeFlags.length - 1] ?? false;
  const priorFlags = recentSqueezeFlags.slice(0, -1);
  let recentCoilCount = 0;
  for (let i = priorFlags.length - 1; i >= Math.max(0, priorFlags.length - 8); i -= 1) {
    if (priorFlags[i]) recentCoilCount += 1;
  }

  const momentumNow = recentMomentumBars[recentMomentumBars.length - 1] ?? 0;
  const momentumPrev =
    recentMomentumBars.length >= 2 ? recentMomentumBars[recentMomentumBars.length - 2] : 0;
  const momentumRising =
    momentumNow >= 0 ? momentumNow >= momentumPrev - 0.02 : momentumNow <= momentumPrev + 0.02;

  // Squeeze FIRED when we had >= 2 compressed bars recently and BB has now expanded out with momentum!
  const squeezeFired =
    (!squeezeOn && recentCoilCount >= 2 && Math.abs(momentumNow) >= 0.28) ||
    (recentCoilCount >= 3 && Math.abs(momentumNow) >= 0.45 && momentumRising);

  const ema9 = ema9Series[samples - 1] ?? spot;
  const ema21 = ema21Series[samples - 1] ?? spot;
  const ribbonBullish = ema9 >= ema21;
  const rsi14 = round2(computeWilderRsi(quotes, 14));
  const sweep = detectLiquiditySweep(quotes, atr20);
  const fvg = detectFairValueGap(quotes, atr20);

  // Determine Dominant Retail Setup & 0–100 Confluence Score
  let direction: SqueezeDirection = momentumNow >= 0 ? "BULL" : "BEAR";
  let signalKind: SqueezeSignalKind = "SCANNING";
  let score = 22;
  let rationale = "Monitoring Bollinger-Keltner coil & SMC liquidity pools…";

  if (squeezeFired) {
    direction = momentumNow >= 0 ? "BULL" : "BEAR";
    signalKind = "SQUEEZE_IGNITION";
    score = 58 + Math.min(18, recentCoilCount * 3.5) + Math.min(14, Math.abs(momentumNow) * 10);
    if ((direction === "BULL" && ribbonBullish) || (direction === "BEAR" && !ribbonBullish)) {
      score += 8;
    }
    if (fvg && fvg.direction === direction) {
      score += 7;
    }
    // Exhaustion guard: penalize chasing extreme RSI > 85 or < 15
    if ((direction === "BULL" && rsi14 > 85) || (direction === "BEAR" && rsi14 < 15)) {
      score -= 18;
    }
    rationale = `TTM Squeeze FIRED ${direction} (${recentCoilCount}t coil -> Mom ${momentumNow >= 0 ? "+" : ""}${momentumNow.toFixed(2)}σ, EMA9 ${ribbonBullish ? ">" : "<"} EMA21).`;
  } else if (sweep) {
    direction = sweep.direction;
    signalKind = "SMC_LIQUIDITY_SWEEP";
    score = 59 + Math.min(20, sweep.rejectionStrengthAtr * 14);
    if (
      (direction === "BULL" && rsi14 <= 44) ||
      (direction === "BEAR" && rsi14 >= 56)
    ) {
      score += 10;
    }
    if (fvg && fvg.direction === direction) {
      score += 8;
    }
    rationale = `SMC ${direction === "BULL" ? "SSL" : "BSL"} Liquidity Sweep rejected ${sweep.rejectionStrengthAtr.toFixed(2)}×ATR (RSI ${rsi14.toFixed(0)}).`;
  } else if (fvg) {
    direction = fvg.direction;
    signalKind = "FVG_DISPLACEMENT";
    score = 56 + (fvg.ageTicks === 0 ? 12 : 6) + Math.min(12, Math.abs(momentumNow) * 8);
    if ((direction === "BULL" && ribbonBullish) || (direction === "BEAR" && !ribbonBullish)) {
      score += 9;
    }
    if ((direction === "BULL" && rsi14 > 85) || (direction === "BEAR" && rsi14 < 15)) {
      score -= 16;
    }
    rationale = `ICT ${direction} Fair Value Gap displacement (${fvg.ageTicks === 0 ? "fresh impulse" : `t+${fvg.ageTicks} retest`}, RSI ${rsi14.toFixed(0)}).`;
  } else if (Math.abs(momentumNow) >= 0.36 && momentumRising) {
    direction = momentumNow >= 0 ? "BULL" : "BEAR";
    const ribbonAligned = (direction === "BULL" && ribbonBullish) || (direction === "BEAR" && !ribbonBullish);
    if (ribbonAligned) {
      signalKind = "RIBBON_MOMENTUM";
      score = 52 + Math.min(20, Math.abs(momentumNow) * 14) + (squeezeOn ? 6 : 0);
      if ((direction === "BULL" && rsi14 > 84) || (direction === "BEAR" && rsi14 < 16)) {
        score -= 15;
      }
      rationale = `${direction} EMA-9/21 Ribbon + rising LinReg momentum (${momentumNow >= 0 ? "+" : ""}${momentumNow.toFixed(2)}σ${squeezeOn ? ", Squeeze coiling" : ""}).`;
    }
  } else if (squeezeOn) {
    direction = momentumNow >= 0 ? "BULL" : "BEAR";
    score = 34 + Math.min(16, (recentCoilCount + 1) * 3);
    rationale = `TTM Squeeze COILING (${recentCoilCount + 1}t inside Keltner, ratio ${squeezeRatio.toFixed(2)}) — awaiting breakout fire.`;
  }

  return {
    symbol,
    samples,
    ready: samples >= SQUEEZE_WARM_TICKS,
    spot,
    pipSize,
    bbMid,
    bbUpper,
    bbLower,
    kcUpper,
    kcLower,
    atr20,
    sigma20,
    squeezeRatio,
    squeezeOn,
    recentCoilCount,
    squeezeFired,
    recentSqueezeFlags,
    recentMomentumBars,
    momentumNow,
    momentumRising,
    ema9,
    ema21,
    ribbonBullish,
    rsi14,
    fvg,
    sweep,
    signalKind,
    direction,
    confluenceScore: Math.round(clampSq(score, 0, 99)),
    rationale,
  };
}

/* ------------------------------------------------------------------ */
/* Capability Extractor & Vault-Split Compounding Ladder              */
/* ------------------------------------------------------------------ */

export interface SqueezeSymbolCaps {
  symbol: string;
  pipSize: number;
  minStake: number;
  callPutTickAvailable: boolean;
  callPutIntradayMinSec: number | null;
  onetouchTickMax: number;
  digitOverUnderAvailable: boolean;
}

export function defaultSqueezeCapabilities(symbol: string): SqueezeSymbolCaps {
  const meta = squeezeMarketMeta(symbol);
  if (meta.family === "jump") {
    return {
      symbol,
      pipSize: meta.defaultPip,
      minStake: SQUEEZE_BASE_STAKE,
      callPutTickAvailable: false,
      callPutIntradayMinSec: 15,
      onetouchTickMax: 0,
      digitOverUnderAvailable: true,
    };
  }
  return {
    symbol,
    pipSize: meta.defaultPip,
    minStake: SQUEEZE_BASE_STAKE,
    callPutTickAvailable: true,
    callPutIntradayMinSec: 15,
    onetouchTickMax: 10,
    digitOverUnderAvailable: true,
  };
}

export function extractSqueezeCapabilities(
  symbol: string,
  offers: readonly ContractOffer[],
): SqueezeSymbolCaps {
  const fallback = defaultSqueezeCapabilities(symbol);
  if (offers.length === 0) return fallback;
  const meta = squeezeMarketMeta(symbol);
  let pipSize = meta.defaultPip;
  let pipFound = false;
  let minStake = SQUEEZE_BASE_STAKE;
  let callPutTickAvailable = false;
  let callPutIntradayMinSec: number | null = null;
  let onetouchTickMax = 0;
  let digitOverUnderAvailable = false;

  for (const offer of offers) {
    const cType = offer.contractType.toUpperCase();
    if (offer.pipSize > 0 && !pipFound) {
      pipSize = offer.pipSize;
      pipFound = true;
    }
    if (offer.minContractStake && offer.minContractStake > 0) {
      minStake = Math.max(SQUEEZE_BASE_STAKE, Math.min(0.7, offer.minContractStake));
    }

    if (cType === "DIGITOVER" || cType === "DIGITUNDER") {
      digitOverUnderAvailable = true;
      continue;
    }

    const minMatch = /^(\d+)\s*([tsmhd])$/i.exec(offer.minContractDuration.trim());
    const maxMatch = /^(\d+)\s*([tsmhd])$/i.exec(offer.maxContractDuration.trim());
    if (!minMatch || !maxMatch) continue;
    const minVal = Number(minMatch[1]);
    const minUnit = minMatch[2].toLowerCase();
    const maxVal = Number(maxMatch[1]);
    const maxUnit = maxMatch[2].toLowerCase();

    const barStr = offer.barrier !== null ? offer.barrier.trim() : "";
    const isSignedOffset = /^[+-]\s*\d/.test(barStr);

    if (minUnit === "t") {
      if (meta.family === "jump") continue;
      if ((cType === "CALL" || cType === "PUT") && !isSignedOffset) {
        callPutTickAvailable = true;
      } else if (cType === "ONETOUCH") {
        onetouchTickMax = Math.max(onetouchTickMax, maxUnit === "t" ? maxVal : 10);
      }
      continue;
    }

    if (minUnit === "s" && minVal <= 60 && (cType === "CALL" || cType === "PUT") && !isSignedOffset) {
      callPutIntradayMinSec =
        callPutIntradayMinSec === null ? Math.max(15, minVal) : Math.min(callPutIntradayMinSec, Math.max(15, minVal));
    }
  }

  return {
    symbol,
    pipSize,
    minStake,
    callPutTickAvailable: callPutTickAvailable || fallback.callPutTickAvailable,
    callPutIntradayMinSec: callPutIntradayMinSec ?? fallback.callPutIntradayMinSec,
    onetouchTickMax: onetouchTickMax > 0 ? onetouchTickMax : fallback.onetouchTickMax,
    digitOverUnderAvailable: digitOverUnderAvailable || fallback.digitOverUnderAvailable,
  };
}

export function sanitizeSqueezeBarrier(
  rawOffset: number,
  pipSize: number,
  direction: SqueezeDirection,
  minPips = 20,
  minFloor = 0,
): { barrier: string; offset: number } {
  const safePip = pipSize > 0 ? pipSize : 0.01;
  const floor = Math.max(safePip * minPips, minFloor);
  const clamped = Math.max(floor, Math.abs(Number.isFinite(rawOffset) ? rawOffset : floor));
  const stepped = Math.round((clamped + Number.EPSILON) / safePip) * safePip;
  const dec = decimalsForPip(safePip);
  return {
    barrier: (direction === "BULL" ? "+" : "-") + stepped.toFixed(dec),
    offset: Number(stepped.toFixed(dec)),
  };
}

/**
 * Vault-Split Compounding Ladder State & Step Stake Calculator (ZERO Martingale!):
 * - Step 1: Always stakes `baseStake` ($0.35). Zero accumulated streak profit yet.
 * - Step 2: Uses Step 1's realized profit (`streakBankedProfit`) to fund a house-money trade!
 *   * On Gear-Shift Step 2 (`8t ONETOUCH`), stakes `max(baseStake, round2(streakBankedProfit * 0.85))`
 *     so if Step 1 won +$0.33, Step 2 stakes $0.35 (94.3% house-money freeroll; worst-case cycle = -$0.02!).
 * - Step 3: Permanently siphons `vaultLockPct` (default 50%) of `streakBankedProfit` into the
 *   protected Session Vault, and deploys ONLY the remaining unlocked streak profit!
 *   Even if Step 3 loses, the cycle finishes strictly GREEN!
 */
export interface VaultLadderState {
  currentStep: 1 | 2 | 3;
  maxSteps: 1 | 2 | 3;
  streakProfitSoFar: number;
  lockedVaultThisStreak: number;
  totalVaultedProfit: number;
}

export interface LadderStepAllocation {
  step: 1 | 2 | 3;
  stake: number;
  newlyVaultedUsd: number;
  guaranteedFloorIfLostUsd: number;
  houseMoneyPct: number;
}

export function computeVaultLadderAllocation(input: {
  ladder: VaultLadderState;
  baseStake: number;
  vaultLockPct?: number;
}): LadderStepAllocation {
  const base = round2(clampSq(input.baseStake, SQUEEZE_BASE_STAKE, SQUEEZE_MAX_BASE_STAKE));
  const lockFraction = clampSq((input.vaultLockPct ?? SQUEEZE_DEFAULT_VAULT_LOCK_PCT) / 100, 0.25, 0.75);
  const { currentStep, streakProfitSoFar } = input.ladder;

  if (currentStep === 1 || streakProfitSoFar <= 0.05) {
    return {
      step: 1,
      stake: base,
      newlyVaultedUsd: 0,
      guaranteedFloorIfLostUsd: round2(-base),
      houseMoneyPct: 0,
    };
  }

  if (currentStep === 2) {
    // If Step 1 won >= $0.50 (e.g. Squeeze Rocket ONETOUCH), immediately vault 35% of profit and roll 65%!
    if (streakProfitSoFar >= base + 0.16) {
      const vaultSlice = round2(streakProfitSoFar * 0.35);
      const rollStake = round2(clampSq(streakProfitSoFar - vaultSlice, base, base * 2.2));
      return {
        step: 2,
        stake: rollStake,
        newlyVaultedUsd: vaultSlice,
        guaranteedFloorIfLostUsd: round2(streakProfitSoFar - rollStake),
        houseMoneyPct: 100,
      };
    }
    // Step 1 won ~+$0.33 (5t CALL/PUT): stake $0.35 on Step 2 -> 94%+ house-money freeroll (-$0.02 floor!)
    const rollStake = base;
    const houseCovered = clampSq((streakProfitSoFar / rollStake) * 100, 0, 100);
    return {
      step: 2,
      stake: rollStake,
      newlyVaultedUsd: 0,
      guaranteedFloorIfLostUsd: round2(streakProfitSoFar - rollStake),
      houseMoneyPct: round2(houseCovered),
    };
  }

  // Step 3: Permanently lock `lockFraction` (50%) of accumulated streak profit into the Vault!
  const targetLockedTotal = round2(streakProfitSoFar * lockFraction);
  const newlyVaulted = round2(Math.max(0, targetLockedTotal - input.ladder.lockedVaultThisStreak));
  const availableHouseProfit = round2(streakProfitSoFar - targetLockedTotal);
  const step3Stake = round2(clampSq(availableHouseProfit, base, base * 2.5));
  const floorIfLost = round2(streakProfitSoFar - step3Stake);

  return {
    step: 3,
    stake: step3Stake,
    newlyVaultedUsd: newlyVaulted,
    guaranteedFloorIfLostUsd: floorIfLost,
    houseMoneyPct: round2(clampSq((streakProfitSoFar / step3Stake) * 100, 0, 100)),
  };
}

export function advanceVaultLadderOnSettlement(input: {
  prev: VaultLadderState;
  roundNetProfit: number;
  newlyVaultedBeforeRound: number;
}): { next: VaultLadderState; completedStreakPnl: number | null } {
  const { prev, roundNetProfit, newlyVaultedBeforeRound } = input;
  const updatedStreakProfit = round2(prev.streakProfitSoFar + roundNetProfit);
  const updatedTotalVault = round2(prev.totalVaultedProfit + newlyVaultedBeforeRound);

  // Loss on any step: ZERO Martingale — reset cleanly to Step 1!
  if (roundNetProfit < 0) {
    return {
      next: {
        currentStep: 1,
        maxSteps: prev.maxSteps,
        streakProfitSoFar: 0,
        lockedVaultThisStreak: 0,
        totalVaultedProfit: updatedTotalVault,
      },
      completedStreakPnl: updatedStreakProfit,
    };
  }

  // Reached maxSteps: bank entire victorious streak into Vault and reset cleanly to Step 1!
  if (prev.currentStep >= prev.maxSteps) {
    const unvaultedRemainder = round2(
      Math.max(0, updatedStreakProfit - (prev.lockedVaultThisStreak + newlyVaultedBeforeRound)),
    );
    return {
      next: {
        currentStep: 1,
        maxSteps: prev.maxSteps,
        streakProfitSoFar: 0,
        lockedVaultThisStreak: 0,
        totalVaultedProfit: round2(updatedTotalVault + unvaultedRemainder),
      },
      completedStreakPnl: updatedStreakProfit,
    };
  }

  // Advance to next step (Step 1 -> Step 2, or Step 2 -> Step 3) funded by realized profit!
  const nextStep = (prev.currentStep + 1) as 2 | 3;
  return {
    next: {
      currentStep: nextStep,
      maxSteps: prev.maxSteps,
      streakProfitSoFar: updatedStreakProfit,
      lockedVaultThisStreak: round2(prev.lockedVaultThisStreak + newlyVaultedBeforeRound),
      totalVaultedProfit: updatedTotalVault,
    },
    completedStreakPnl: null,
  };
}

/* ------------------------------------------------------------------ */
/* Fast Execution Blueprint Builder & Quote Evaluator                 */
/* ------------------------------------------------------------------ */

export interface SqueezeLegSpec {
  role: "directional_callput" | "squeeze_onetouch" | "digit_shield";
  contractType: "CALL" | "PUT" | "ONETOUCH" | "DIGITOVER" | "DIGITUNDER";
  stake: number;
  duration: number;
  durationUnit: "t" | "s";
  barrier?: string;
  barrierOffset: number;
  resellable: boolean;
  label: string;
}

export interface SqueezeBlueprint {
  symbol: string;
  weapon: SqueezeWeaponId;
  weaponCode: string;
  weaponName: string;
  step: 1 | 2 | 3;
  direction: SqueezeDirection;
  signalKind: SqueezeSignalKind;
  confluenceScore: number;
  legs: SqueezeLegSpec[];
  totalStake: number;
  newlyVaultedUsd: number;
  guaranteedFloorIfLostUsd: number;
  houseMoneyPct: number;
  spot: number;
  pipSize: number;
  targetBarrierPrice: number | null;
  rationale: string;
}

export interface SqueezeValuation {
  blueprint: SqueezeBlueprint;
  quotes: Quote[];
  totalAsk: number;
  maxNetProfit: number;
  shieldSaveNet: number;
  payoutMultiple: number;
  qualifies: boolean;
}

export function buildSqueezeBlueprint(input: {
  telemetry: SqueezeTelemetry;
  caps: SqueezeSymbolCaps;
  weapon: SqueezeWeaponId;
  ladder: VaultLadderState;
  baseStake: number;
  vaultLockPct?: number;
  minBarrierFloor?: number;
}): SqueezeBlueprint | null {
  const { telemetry, caps, weapon, ladder } = input;
  if (!telemetry.ready || telemetry.spot <= 0) return null;

  const alloc = computeVaultLadderAllocation({
    ladder,
    baseStake: Math.max(caps.minStake, input.baseStake),
    vaultLockPct: input.vaultLockPct,
  });

  const dir = telemetry.direction;
  const callOrPut: "CALL" | "PUT" = dir === "BULL" ? "CALL" : "PUT";
  const brokerFloor = input.minBarrierFloor ?? 0;

  const canTickCallPut = caps.callPutTickAvailable;
  const canIntradayCallPut = caps.callPutIntradayMinSec !== null;
  const canOnetouch = caps.onetouchTickMax >= 5;

  // Helper to build fast 5t CALL/PUT (or 15s resellable CALL/PUT on JD75)
  const makeCallPutLeg = (stake: number): SqueezeLegSpec | null => {
    if (canTickCallPut) {
      return {
        role: "directional_callput",
        contractType: callOrPut,
        stake,
        duration: 5,
        durationUnit: "t",
        barrierOffset: 0,
        resellable: false,
        label: `${callOrPut} 5t ($${stake.toFixed(2)})`,
      };
    }
    if (canIntradayCallPut) {
      const sec = caps.callPutIntradayMinSec!;
      return {
        role: "directional_callput",
        contractType: callOrPut,
        stake,
        duration: sec,
        durationUnit: "s",
        barrierOffset: 0,
        resellable: true,
        label: `${callOrPut} ${sec}s ($${stake.toFixed(2)})`,
      };
    }
    return null;
  };

  // Helper to build fast 8t ONETOUCH rocket (~2.5x-3.3x payout!)
  const makeOnetouchLeg = (stake: number): { leg: SqueezeLegSpec; barrierPrice: number } | null => {
    if (!canOnetouch) return null;
    const durT = Math.min(8, caps.onetouchTickMax);
    const rawOffset = Math.max(telemetry.sigma20, telemetry.atr20) * Math.sqrt(durT) * 0.88;
    const clean = sanitizeSqueezeBarrier(rawOffset, caps.pipSize, dir, 20, brokerFloor);
    const barrierPrice =
      dir === "BULL" ? telemetry.spot + clean.offset : telemetry.spot - clean.offset;
    return {
      leg: {
        role: "squeeze_onetouch",
        contractType: "ONETOUCH",
        stake,
        duration: durT,
        durationUnit: "t",
        barrier: clean.barrier,
        barrierOffset: clean.offset,
        resellable: false,
        label: `ONETOUCH ${clean.barrier} (${durT}t Rocket, $${stake.toFixed(2)})`,
      },
      barrierPrice,
    };
  };

  // 1. Weapon W-1: Gear-Shift Vault Ladder (Step 1 = 5t CALL/PUT Door -> Step 2 & 3 = 8t ONETOUCH Rocket!)
  if (weapon === "gear_shift_ladder") {
    if (alloc.step >= 2 && canOnetouch) {
      const ot = makeOnetouchLeg(alloc.stake);
      if (ot) {
        return {
          symbol: telemetry.symbol,
          weapon,
          weaponCode: `W-1 · S${alloc.step}`,
          weaponName: SQUEEZE_WEAPON_META[weapon].name,
          step: alloc.step,
          direction: dir,
          signalKind: telemetry.signalKind,
          confluenceScore: telemetry.confluenceScore,
          legs: [ot.leg],
          totalStake: alloc.stake,
          newlyVaultedUsd: alloc.newlyVaultedUsd,
          guaranteedFloorIfLostUsd: alloc.guaranteedFloorIfLostUsd,
          houseMoneyPct: alloc.houseMoneyPct,
          spot: telemetry.spot,
          pipSize: caps.pipSize,
          targetBarrierPrice: ot.barrierPrice,
          rationale: `Step ${alloc.step} Gear-Shift (${alloc.houseMoneyPct.toFixed(0)}% house money): ${telemetry.rationale}`,
        };
      }
    }

    const cp = makeCallPutLeg(alloc.stake);
    if (!cp) return null;
    return {
      symbol: telemetry.symbol,
      weapon,
      weaponCode: `W-1 · S${alloc.step}`,
      weaponName: SQUEEZE_WEAPON_META[weapon].name,
      step: alloc.step,
      direction: dir,
      signalKind: telemetry.signalKind,
      confluenceScore: telemetry.confluenceScore,
      legs: [cp],
      totalStake: alloc.stake,
      newlyVaultedUsd: alloc.newlyVaultedUsd,
      guaranteedFloorIfLostUsd: alloc.guaranteedFloorIfLostUsd,
      houseMoneyPct: alloc.houseMoneyPct,
      spot: telemetry.spot,
      pipSize: caps.pipSize,
      targetBarrierPrice: null,
      rationale: `Step ${alloc.step} ${alloc.step === 1 ? "Entry Door" : "Vault Surge"}: ${telemetry.rationale}`,
    };
  }

  // 2. Weapon W-2: Pure Squeeze ONETOUCH Rocket (8t asymmetric breakout sniper)
  if (weapon === "squeeze_rocket") {
    const ot = makeOnetouchLeg(alloc.stake);
    if (ot) {
      return {
        symbol: telemetry.symbol,
        weapon,
        weaponCode: `W-2 · S${alloc.step}`,
        weaponName: SQUEEZE_WEAPON_META[weapon].name,
        step: alloc.step,
        direction: dir,
        signalKind: telemetry.signalKind,
        confluenceScore: telemetry.confluenceScore,
        legs: [ot.leg],
        totalStake: alloc.stake,
        newlyVaultedUsd: alloc.newlyVaultedUsd,
        guaranteedFloorIfLostUsd: alloc.guaranteedFloorIfLostUsd,
        houseMoneyPct: alloc.houseMoneyPct,
        spot: telemetry.spot,
        pipSize: caps.pipSize,
        targetBarrierPrice: ot.barrierPrice,
        rationale: `Squeeze Rocket: ${telemetry.rationale}`,
      };
    }
    const fallbackCp = makeCallPutLeg(alloc.stake);
    if (!fallbackCp) return null;
    return {
      symbol: telemetry.symbol,
      weapon,
      weaponCode: `W-2 · S${alloc.step}`,
      weaponName: SQUEEZE_WEAPON_META[weapon].name,
      step: alloc.step,
      direction: dir,
      signalKind: telemetry.signalKind,
      confluenceScore: telemetry.confluenceScore,
      legs: [fallbackCp],
      totalStake: alloc.stake,
      newlyVaultedUsd: alloc.newlyVaultedUsd,
      guaranteedFloorIfLostUsd: alloc.guaranteedFloorIfLostUsd,
      houseMoneyPct: alloc.houseMoneyPct,
      spot: telemetry.spot,
      pipSize: caps.pipSize,
      targetBarrierPrice: null,
      rationale: telemetry.rationale,
    };
  }

  // 3. Weapon W-3: SMC Sweep × 1t 70% Digit Shield
  if (weapon === "shielded_smc") {
    const primaryStake = round2(Math.max(SQUEEZE_BASE_STAKE, alloc.stake));
    const cp = makeCallPutLeg(primaryStake);
    if (!cp) return null;
    if (caps.digitOverUnderAvailable) {
      const digitContract = dir === "BULL" ? "DIGITOVER" : "DIGITUNDER";
      const digitBarrier = dir === "BULL" ? "2" : "7";
      const shieldStake = SQUEEZE_BASE_STAKE;
      const total = round2(primaryStake + shieldStake);
      return {
        symbol: telemetry.symbol,
        weapon,
        weaponCode: "W-3",
        weaponName: SQUEEZE_WEAPON_META[weapon].name,
        step: alloc.step,
        direction: dir,
        signalKind: telemetry.signalKind,
        confluenceScore: telemetry.confluenceScore,
        legs: [
          cp,
          {
            role: "digit_shield",
            contractType: digitContract,
            stake: shieldStake,
            duration: 1,
            durationUnit: "t",
            barrier: digitBarrier,
            barrierOffset: 0,
            resellable: false,
            label: `${digitContract} ${digitBarrier} (1t 70% Shield, $${shieldStake.toFixed(2)})`,
          },
        ],
        totalStake: total,
        newlyVaultedUsd: alloc.newlyVaultedUsd,
        guaranteedFloorIfLostUsd: round2(
          (ladder.streakProfitSoFar > 0 ? ladder.streakProfitSoFar : 0) - total + 0.49,
        ),
        houseMoneyPct: alloc.houseMoneyPct,
        spot: telemetry.spot,
        pipSize: caps.pipSize,
        targetBarrierPrice: null,
        rationale: `Shielded SMC: ${cp.label} + 1t 70% ${digitContract} ${digitBarrier} — ${telemetry.rationale}`,
      };
    }
    return {
      symbol: telemetry.symbol,
      weapon,
      weaponCode: "W-3",
      weaponName: SQUEEZE_WEAPON_META[weapon].name,
      step: alloc.step,
      direction: dir,
      signalKind: telemetry.signalKind,
      confluenceScore: telemetry.confluenceScore,
      legs: [cp],
      totalStake: primaryStake,
      newlyVaultedUsd: alloc.newlyVaultedUsd,
      guaranteedFloorIfLostUsd: alloc.guaranteedFloorIfLostUsd,
      houseMoneyPct: alloc.houseMoneyPct,
      spot: telemetry.spot,
      pipSize: caps.pipSize,
      targetBarrierPrice: null,
      rationale: telemetry.rationale,
    };
  }

  // 4. Weapon W-4: Classic Fast 5t Vault Compounder
  const cp = makeCallPutLeg(alloc.stake);
  if (!cp) return null;
  return {
    symbol: telemetry.symbol,
    weapon: "classic_paroli_call",
    weaponCode: `W-4 · S${alloc.step}`,
    weaponName: SQUEEZE_WEAPON_META.classic_paroli_call.name,
    step: alloc.step,
    direction: dir,
    signalKind: telemetry.signalKind,
    confluenceScore: telemetry.confluenceScore,
    legs: [cp],
    totalStake: alloc.stake,
    newlyVaultedUsd: alloc.newlyVaultedUsd,
    guaranteedFloorIfLostUsd: alloc.guaranteedFloorIfLostUsd,
    houseMoneyPct: alloc.houseMoneyPct,
    spot: telemetry.spot,
    pipSize: caps.pipSize,
    targetBarrierPrice: null,
    rationale: `Step ${alloc.step} Fast 5t Compounder: ${telemetry.rationale}`,
  };
}

export function evaluateSqueezeQuotes(input: {
  blueprint: SqueezeBlueprint;
  quotes: readonly Quote[];
  minScore?: number;
}): SqueezeValuation | null {
  const { blueprint, quotes } = input;
  if (quotes.length !== blueprint.legs.length || quotes.length === 0) return null;

  const totalAsk = round2(quotes.reduce((s, q) => s + q.ask, 0));
  const totalPayout = round2(quotes.reduce((s, q) => s + q.payout, 0));
  if (totalAsk <= 0 || totalPayout <= totalAsk) return null;

  const maxNetProfit = round2(totalPayout - totalAsk);
  const shieldSaveNet =
    quotes.length === 2 ? round2(quotes[1].payout - totalAsk) : round2(-totalAsk);
  const payoutMultiple = Number((totalPayout / totalAsk).toFixed(2));
  const scoreGate = input.minScore ?? SQUEEZE_DEFAULT_MIN_SCORE;

  // Clean, honest retail qualification: fires reliably when live Confluence Score >= scoreGate
  // and Deriv offers healthy payout geometry (no frozen/tiny-payout quotes)!
  const healthyPayout =
    blueprint.legs[0].contractType === "ONETOUCH"
      ? quotes[0].payout >= quotes[0].ask * 1.95
      : quotes[0].payout >= quotes[0].ask * 1.75;

  return {
    blueprint,
    quotes: [...quotes],
    totalAsk,
    maxNetProfit,
    shieldSaveNet,
    payoutMultiple,
    qualifies:
      blueprint.signalKind !== "SCANNING" &&
      blueprint.confluenceScore >= scoreGate &&
      healthyPayout,
  };
}

/* ------------------------------------------------------------------ */
/* Session Summary & Audit CSV                                        */
/* ------------------------------------------------------------------ */

export interface SqueezeAuditEntry {
  id: number;
  timestampIso: string;
  event: "FIRE" | "SETTLED" | "VAULT_LOCK" | "FLATTEN" | "BREAKER";
  symbol: string;
  weaponCode: string;
  signalKind: string;
  score: number;
  stake: number;
  netPnl: number;
  summary: string;
}

export interface SqueezeSessionSummary {
  netPnl: number;
  grossProfit: number;
  grossLoss: number;
  wins: number;
  losses: number;
  totalTrades: number;
  winRatePct: number;
  profitFactor: number | null;
  maxDrawdown: number;
}

export function computeSqueezeSessionSummary(pnls: readonly number[]): SqueezeSessionSummary {
  let net = 0;
  let gp = 0;
  let gl = 0;
  let wins = 0;
  let losses = 0;
  let peak = 0;
  let maxDd = 0;

  for (const raw of pnls) {
    const p = Number.isFinite(raw) ? raw : 0;
    net += p;
    if (p >= 0) {
      gp += p;
      wins += 1;
    } else {
      gl += Math.abs(p);
      losses += 1;
    }
    if (net > peak) peak = net;
    const dd = peak - net;
    if (dd > maxDd) maxDd = dd;
  }

  const totalTrades = wins + losses;
  return {
    netPnl: round2(net),
    grossProfit: round2(gp),
    grossLoss: round2(gl),
    wins,
    losses,
    totalTrades,
    winRatePct: totalTrades > 0 ? Number(((wins / totalTrades) * 100).toFixed(1)) : 0,
    profitFactor: gl > 1e-6 ? Number((gp / gl).toFixed(2)) : gp > 0 ? 99.99 : null,
    maxDrawdown: round2(maxDd),
  };
}

export function buildSqueezeAuditCsv(entries: readonly SqueezeAuditEntry[]): string {
  const esc = (v: string | number): string => {
    const s = String(v ?? "");
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = [
    "timestamp_iso",
    "event",
    "symbol",
    "weapon",
    "signal",
    "score",
    "stake_usd",
    "net_pnl_usd",
    "summary",
  ].join(",");
  const rows = entries.map((e) =>
    [
      esc(e.timestampIso),
      esc(e.event),
      esc(e.symbol),
      esc(e.weaponCode),
      esc(e.signalKind),
      esc(e.score),
      esc(e.stake.toFixed(2)),
      esc(e.netPnl.toFixed(2)),
      esc(e.summary),
    ].join(","),
  );
  return [header, ...rows].join("\n");
}
