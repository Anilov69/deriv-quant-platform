/**
 * Pure math and state helpers for the multi-symbol Paroli sniper (Page 04).
 *
 * Structural invariants:
 * 1. Strictly Bounded Cash Risk: Never risk more than baseStake of principal on any burst.
 * 2. Zero Martingale: Never increase Step-1 stake after a loss.
 * 3. House-Money Asymmetric Compounding: Step 2+ deploys only Step 1's settled payout
 *    so higher-frequency Step-1 entries (40% / 50%) still clear 3x-8x losses per full win.
 */

export type ParoliTail = "over" | "under";
export type ParoliDirection = "both" | "over" | "under";
export type Step1Tier = "30" | "40" | "50";
export type Step2Regime = "momentum" | "chop";
export type VaultStage = "cushion_build" | "house_velocity" | "locked";

export type ParoliOutcome =
  | "BANKED"
  | "PAROLI_JACKPOT"
  | "STEP3_MEGA_JACKPOT"
  | "CUSHION_DOUBLE_JACKPOT"
  | "CUSHION_LOCK_WIN"
  | "PARACHUTE_BREAK_EVEN"
  | "STEP_2_BREAK"
  | "STEP_3_BREAK"
  | "STEP_1_MISS"
  | "ROLL_ABORTED"
  | "CROSS_PHYSICS_DOUBLE_SMASH"
  | "BARRIER_RESCUE_WIN"
  | "DIGIT_CUSHION_WIN"
  | "STEP_2_CROSS_MISS"
  | "TRI_CUSHION_TRIPLE_CROWN"
  | "TRI_CUSHION_DOUBLE_LOCK"
  | "TRI_CUSHION_FLOOR_WIN";

export interface DroughtState {
  high: number;
  low: number;
  lastDigit: number | null;
  ticks: number;
}

/** Independent Step-1 drought counters for 40% (Over 5 / Under 4) and 50% (Over 4 / Under 5) tiers. */
export interface TierDroughtState {
  high40: number;
  low40: number;
  high50: number;
  low50: number;
}

export interface RadarDrought {
  symbol: string;
  high: number;
  low: number;
  enabled: boolean;
  ready: boolean;
  /** False only when contracts_for explicitly says the tail is unsupported. */
  overAvailable: boolean;
  underAvailable: boolean;
  order: number;
  /** Optional rolling digit quality metrics for Step-1 smart selection. */
  entropy?: number;
  repeatRate?: number;
  sampleCount?: number;
}

export interface TriggerCandidate {
  symbol: string;
  tail: ParoliTail;
  drought: number;
  edgeScore?: number;
}

export interface ParoliPlanStep {
  step: number;
  stake: number;
  payout: number;
  profit: number;
  cumulativeStake: number;
  cumulativePayout: number;
}

export interface ParoliPlan {
  baseStake: number;
  steps: ParoliPlanStep[];
  maxRisk: number;
  totalStake: number;
  totalPayout: number;
  finalPayout: number;
  netProfit: number;
  roiPct: number;
  breakevenMisses: number;
  autoStopLoss: number;
  autoTakeProfit: number;
}

export const PAROLI_MIN_STAKE = 0.35;
export const PAROLI_TIER50_MIN_STAKE = 0.36;
export const PAROLI_DEFAULT_STAKE = 0.35;
export const PAROLI_FALLBACK_MULTIPLE = 2.92;
export const PAROLI_DEFAULT_STEPS = 3;
export const PAROLI_MAX_STEPS = 3;
export const PAROLI_DEFAULT_REINVEST_PCT = 100;
export const PAROLI_MIN_REINVEST_PCT = 75;
export const PAROLI_DEFAULT_THRESHOLD = 6;
export const PAROLI_MIN_THRESHOLD = 4;
export const PAROLI_MAX_THRESHOLD = 20;
export const PAROLI_SL_MULTIPLE = 8;
export const PAROLI_TP_MULTIPLE = 2;
export const PAROLI_COOLDOWN_MS = 1500;
export const PAROLI_VAULT_SHIFT_MULTIPLE = 2;
export const PAROLI_TOUCH_MIN_MULTIPLE = 2.6;
export const PAROLI_IMPULSE_ATR_MULTIPLE = 1.5;
export const PAROLI_IMPULSE_MIN_ER3 = 0.65;

export const STEP1_TIERS: readonly Step1Tier[] = ["30", "40", "50"];
export const PAROLI_DEFAULT_TIER: Step1Tier = "40";

/** Live-calibrated Deriv 1-tick digit payout multiples and house margins across Step-1 tiers. */
export const TIER_MULTIPLE: Record<Step1Tier, number> = {
  "30": 3.2,
  "40": 2.43,
  "50": 1.95,
};

export const TIER_VIG_PCT: Record<Step1Tier, number> = {
  "30": 3.4,
  "40": 2.8,
  "50": 2.5,
};

export const TIER_DEFAULT_THRESHOLD: Record<Step1Tier, number> = {
  "30": 8,
  "40": 6,
  "50": 5,
};

export const TIER_MIN_STAKE: Record<Step1Tier, number> = {
  "30": PAROLI_MIN_STAKE,
  "40": PAROLI_MIN_STAKE,
  "50": PAROLI_TIER50_MIN_STAKE,
};

export function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function clampThreshold(value: number): number {
  return Math.round(clamp(value, PAROLI_MIN_THRESHOLD, PAROLI_MAX_THRESHOLD));
}

export function clampReinvestPct(value: number): number {
  return Math.round(clamp(value, PAROLI_MIN_REINVEST_PCT, 100));
}

export function clampSteps(value: number): number {
  return Math.round(clamp(value, 2, PAROLI_MAX_STEPS));
}

export function clampStake(value: number): number {
  return round2(clamp(value, PAROLI_MIN_STAKE, 100));
}

/**
 * In 2-step 50% Cushion mode, two $0.35 legs require $0.70 from Step 1 ($0.36 * 1.95 = $0.70).
 * In 3-step Asymmetric Funnel mode, Step 2 is a single accelerator leg ($0.35 * 1.95 = $0.68 -> $1.33),
 * so even $0.35 works; we enforce $0.36 only when 50% tier runs a 2-step dual-leg split.
 */
export function clampStakeForTier(value: number, tier: Step1Tier, steps = 2): number {
  const floor = tier === "50" && steps <= 2 ? PAROLI_TIER50_MIN_STAKE : PAROLI_MIN_STAKE;
  return round2(clamp(value, floor, 100));
}

export function highTail(digit: number): boolean {
  return digit === 7 || digit === 8 || digit === 9;
}

export function lowTail(digit: number): boolean {
  return digit === 0 || digit === 1 || digit === 2;
}

export function digitMatchesTierTail(digit: number, tier: Step1Tier, tail: ParoliTail): boolean {
  if (tier === "40") return tail === "over" ? digit >= 6 : digit <= 3;
  if (tier === "50") return tail === "over" ? digit >= 5 : digit <= 4;
  return tail === "over" ? highTail(digit) : lowTail(digit);
}

export function tierBarriers(tier: Step1Tier): { over: string; under: string } {
  if (tier === "40") return { over: "5", under: "4" };
  if (tier === "50") return { over: "4", under: "5" };
  return { over: "6", under: "3" };
}

export function tierTailLabel(tier: Step1Tier, tail: ParoliTail): string {
  if (tier === "40") return tail === "over" ? "Over 5 (6-9)" : "Under 4 (0-3)";
  if (tier === "50") return tail === "over" ? "Over 4 (5-9)" : "Under 5 (0-4)";
  return tail === "over" ? "Over 6 (7,8,9)" : "Under 3 (0,1,2)";
}

export function tierTailShort(tier: Step1Tier, tail: ParoliTail): string {
  if (tier === "40") return tail === "over" ? "Over 5" : "Under 4";
  if (tier === "50") return tail === "over" ? "Over 4" : "Under 5";
  return tail === "over" ? "Over 6" : "Under 3";
}

/** Fixed-width extraction keeps a trailing zero from 1794.20. */
export function digitFromQuote(quote: number, decimals: number): number | null {
  if (!Number.isFinite(quote) || quote < 0) return null;
  const places = Math.round(clamp(decimals, 0, 8));
  const text = quote.toFixed(places);
  const last = text.slice(-1);
  if (last < "0" || last > "9") return null;
  return Number(last);
}

export function decimalsFromPip(pip: number): number {
  if (!Number.isFinite(pip) || pip <= 0) return 2;
  return Math.round(clamp(-Math.log10(pip), 0, 8));
}

export function emptyDrought(): DroughtState {
  return { high: 0, low: 0, lastDigit: null, ticks: 0 };
}

export function advanceDrought(previous: DroughtState, digit: number | null): DroughtState {
  if (digit === null) return previous;
  return {
    high: highTail(digit) ? 0 : previous.high + 1,
    low: lowTail(digit) ? 0 : previous.low + 1,
    lastDigit: digit,
    ticks: previous.ticks + 1,
  };
}

export function seedDroughts(quotes: readonly number[], decimals: number): DroughtState {
  let state = emptyDrought();
  for (const quote of quotes) {
    const digit = digitFromQuote(quote, decimals);
    if (digit !== null) state = advanceDrought(state, digit);
  }
  return state;
}

export function emptyTierDrought(): TierDroughtState {
  return { high40: 0, low40: 0, high50: 0, low50: 0 };
}

export function advanceTierDrought(previous: TierDroughtState, digit: number | null): TierDroughtState {
  if (digit === null) return previous;
  return {
    high40: digit >= 6 ? 0 : previous.high40 + 1,
    low40: digit <= 3 ? 0 : previous.low40 + 1,
    high50: digit >= 5 ? 0 : previous.high50 + 1,
    low50: digit <= 4 ? 0 : previous.low50 + 1,
  };
}

export function seedTierDroughts(quotes: readonly number[], decimals: number): TierDroughtState {
  let state = emptyTierDrought();
  for (const quote of quotes) {
    const digit = digitFromQuote(quote, decimals);
    if (digit !== null) state = advanceTierDrought(state, digit);
  }
  return state;
}

export function droughtForTier(
  state: Pick<DroughtState, "high" | "low"> & Partial<TierDroughtState>,
  tier: Step1Tier,
): { high: number; low: number } {
  if (tier === "40") return { high: state.high40 ?? 0, low: state.low40 ?? 0 };
  if (tier === "50") return { high: state.high50 ?? 0, low: state.low50 ?? 0 };
  return { high: state.high, low: state.low };
}

/**
 * Computes rolling Shannon digit entropy (max ~3.322 bits) and adjacent self-repeat rate
 * so Step 1 avoids sticky step-resonance traps and favors high-dispersion feeds.
 */
export function digitStreamQuality(digits: readonly number[]): {
  entropy: number;
  repeatRate: number;
  sampleCount: number;
  cleanDispersion: boolean;
} {
  const window = digits.slice(-60);
  const n = window.length;
  if (n < 8) {
    return { entropy: 3.25, repeatRate: 0.1, sampleCount: n, cleanDispersion: true };
  }
  const counts = new Array<number>(10).fill(0);
  let repeats = 0;
  for (let i = 0; i < n; i += 1) {
    const d = window[i];
    if (d >= 0 && d <= 9) counts[d] += 1;
    if (i > 0 && window[i] === window[i - 1]) repeats += 1;
  }
  let entropy = 0;
  for (let d = 0; d < 10; d += 1) {
    if (counts[d] > 0) {
      const p = counts[d] / n;
      entropy -= p * Math.log2(p);
    }
  }
  const repeatRate = repeats / (n - 1);
  const cleanDispersion = entropy >= 2.75 && repeatRate <= 0.26;
  return {
    entropy: round2(entropy),
    repeatRate: round2(repeatRate),
    sampleCount: n,
    cleanDispersion,
  };
}

/**
 * Two-Stage Frequency-to-Velocity State Machine:
 * - Stage 1 (sessionPnl < +2x baseStake, e.g. < +$0.70): High-frequency 40% (or 50%) Step-1
 *   door-opener to capture frequent Step-1 entries and compound into 3x-6.7x asymmetric wins.
 * - Stage 2 (sessionPnl >= +2x baseStake): Unlocks 30% High-Octane Velocity ($0.35 -> $1.12)
 *   funded by banked house cushion for 5x-9x multi-loss-clearing bursts.
 */
export function resolveActiveTier(
  selectedTier: Step1Tier,
  autoVaultShift: boolean,
  sessionPnl: number,
  baseStake: number,
): { tier: Step1Tier; stage: VaultStage; shiftTarget: number } {
  const shiftTarget = round2(Math.max(PAROLI_MIN_STAKE, baseStake) * PAROLI_VAULT_SHIFT_MULTIPLE);
  if (!autoVaultShift) {
    return { tier: selectedTier, stage: "locked", shiftTarget };
  }
  if (sessionPnl >= shiftTarget - 1e-9) {
    return { tier: "30", stage: "house_velocity", shiftTarget };
  }
  const cushionTier: Step1Tier = selectedTier === "50" ? "50" : "40";
  return { tier: cushionTier, stage: "cushion_build", shiftTarget };
}

export function directionAllows(direction: ParoliDirection, tail: ParoliTail): boolean {
  return direction === "both" || direction === tail;
}

export function tailLabel(tail: ParoliTail): string {
  return tail === "over" ? "Over 6 (7,8,9)" : "Under 3 (0,1,2)";
}

export function tailShort(tail: ParoliTail): string {
  return tail === "over" ? "Over 6" : "Under 3";
}

export function manualTail(direction: ParoliDirection, high: number, low: number): ParoliTail {
  if (direction === "over") return "over";
  if (direction === "under") return "under";
  return high >= low ? "over" : "under";
}

/**
 * Step-1 Trigger Selection with Microstructure Dispersion Scoring:
 * - Preserves deterministic drought-depth ordering when entropy/repeatRate are omitted.
 * - When live digit quality metrics are provided, penalizes sticky repeat-traps (repeatRate > 0.26
 *   unless drought exceeds threshold + 2) and rewards high Shannon digit dispersion.
 */
export function findTrigger(
  cards: readonly RadarDrought[],
  threshold: number,
  direction: ParoliDirection,
): TriggerCandidate | null {
  const limit = clampThreshold(threshold);
  const candidates: Array<TriggerCandidate & { score: number }> = [];
  for (const card of cards) {
    if (!card.enabled || !card.ready) continue;
    const hasQuality = card.entropy !== undefined && card.repeatRate !== undefined && (card.sampleCount ?? 0) >= 20;
    const stickyTrap = hasQuality && ((card.repeatRate ?? 0) > 0.28 || (card.entropy ?? 3.2) < 2.65);
    const effectiveLimit = stickyTrap ? limit + 2 : limit;

    const qualityBonus = hasQuality
      ? Math.max(0, (card.entropy ?? 3.0) - 2.85) * 1.6 - Math.max(0, (card.repeatRate ?? 0.1) - 0.14) * 5.0
      : 0;

    if (directionAllows(direction, "over") && card.overAvailable && card.high >= effectiveLimit) {
      const score = card.high + qualityBonus;
      candidates.push({ symbol: card.symbol, tail: "over", drought: card.high, edgeScore: round2(score), score });
    }
    if (directionAllows(direction, "under") && card.underAvailable && card.low >= effectiveLimit) {
      const score = card.low + qualityBonus;
      candidates.push({ symbol: card.symbol, tail: "under", drought: card.low, edgeScore: round2(score), score });
    }
  }
  candidates.sort((a, b) => {
    if (Math.abs(b.score - a.score) > 1e-6) return b.score - a.score;
    if (b.drought !== a.drought) return b.drought - a.drought;
    const cardA = cards.find((card) => card.symbol === a.symbol);
    const cardB = cards.find((card) => card.symbol === b.symbol);
    const order = (cardA?.order ?? 0) - (cardB?.order ?? 0);
    if (order !== 0) return order;
    return a.tail === b.tail ? 0 : a.tail === "over" ? -1 : 1;
  });
  const winner = candidates[0];
  if (!winner) return null;
  if (cards.every((c) => c.entropy === undefined)) {
    return { symbol: winner.symbol, tail: winner.tail, drought: winner.drought };
  }
  return { symbol: winner.symbol, tail: winner.tail, drought: winner.drought, edgeScore: winner.edgeScore };
}

export function stepStakeFor(payout: number, reinvestPct: number): number {
  return round2(Math.max(PAROLI_MIN_STAKE, payout * (clampReinvestPct(reinvestPct) / 100)));
}

export function roundQuarter(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 4) / 4;
}

export function autoStopLoss(baseStake: number): number {
  return round2(clampStake(baseStake) * PAROLI_SL_MULTIPLE);
}

export function autoTakeProfit(netBurstProfit: number): number {
  return Math.max(0.25, roundQuarter(Math.max(0, netBurstProfit) * PAROLI_TP_MULTIPLE));
}

export function buildParoliPlan(
  baseStake: number,
  steps: number,
  reinvestPct: number,
  payoutMultiple: number,
): ParoliPlan {
  const safeBase = clampStake(baseStake);
  const count = clampSteps(steps);
  const pct = clampReinvestPct(reinvestPct);
  const multiple = clamp(payoutMultiple, 1.01, 20);
  const planSteps: ParoliPlanStep[] = [];
  let stake = safeBase;
  let cumulativeStake = 0;
  let cumulativePayout = 0;
  for (let step = 1; step <= count; step += 1) {
    const payout = round2(stake * multiple);
    cumulativeStake = round2(cumulativeStake + stake);
    cumulativePayout = round2(cumulativePayout + payout);
    planSteps.push({
      step,
      stake,
      payout,
      profit: round2(payout - stake),
      cumulativeStake,
      cumulativePayout,
    });
    stake = stepStakeFor(payout, pct);
  }
  const totalStake = cumulativeStake;
  const totalPayout = cumulativePayout;
  const netProfit = round2(totalPayout - totalStake);
  return {
    baseStake: safeBase,
    steps: planSteps,
    maxRisk: safeBase,
    totalStake,
    totalPayout,
    finalPayout: planSteps[planSteps.length - 1]?.payout ?? 0,
    netProfit,
    roiPct: safeBase > 0 ? round2((netProfit / safeBase) * 100) : 0,
    breakevenMisses: safeBase > 0 ? netProfit / safeBase : 0,
    autoStopLoss: autoStopLoss(safeBase),
    autoTakeProfit: autoTakeProfit(netProfit),
  };
}

export const OUTCOME_LABEL: Record<ParoliOutcome, string> = {
  BANKED: "Profit banked",
  PAROLI_JACKPOT: "PAROLI JACKPOT",
  STEP3_MEGA_JACKPOT: "3-STEP MEGA JACKPOT",
  CUSHION_DOUBLE_JACKPOT: "CUSHION DOUBLE JACKPOT",
  CUSHION_LOCK_WIN: "CUSHION LOCK WIN",
  PARACHUTE_BREAK_EVEN: "PARACHUTE BREAK-EVEN",
  STEP_2_BREAK: "STEP 2 BREAK",
  STEP_3_BREAK: "STEP 3 BREAK",
  STEP_1_MISS: "STEP 1 MISS",
  ROLL_ABORTED: "ROLL ABORTED",
  CROSS_PHYSICS_DOUBLE_SMASH: "CROSS-PHYSICS DOUBLE SMASH",
  BARRIER_RESCUE_WIN: "BARRIER RESCUE WIN",
  DIGIT_CUSHION_WIN: "DIGIT CUSHION WIN",
  STEP_2_CROSS_MISS: "STEP 2 CROSS MISS",
  TRI_CUSHION_TRIPLE_CROWN: "TRI-CUSHION TRIPLE CROWN",
  TRI_CUSHION_DOUBLE_LOCK: "TRI-CUSHION DOUBLE LOCK",
  TRI_CUSHION_FLOOR_WIN: "TRI-CUSHION FLOOR WIN",
};

export function isBreakOutcome(outcome: ParoliOutcome): boolean {
  return (
    outcome === "STEP_2_BREAK" ||
    outcome === "STEP_2_CROSS_MISS" ||
    outcome === "STEP_3_BREAK" ||
    outcome === "STEP_1_MISS"
  );
}

export function outcomeTone(outcome: ParoliOutcome): "win" | "neutral" | "loss" {
  if (outcome === "ROLL_ABORTED" || outcome === "PARACHUTE_BREAK_EVEN") return "neutral";
  if (isBreakOutcome(outcome)) return "loss";
  return "win";
}

/* ------------------------------------------------------------------ */
/* Progression modes, asymmetric compounding & step-2/step-3 ladders   */
/* ------------------------------------------------------------------ */

export type ProgressionMode =
  | "adaptive_regime"
  | "paroli_cushion"
  | "cross_physics_smash"
  | "tri_cushion"
  | "widening_funnel"
  | "classic_tail"
  | "parachute_skim";

export type DigitContract = "DIGITOVER" | "DIGITUNDER" | "ONETOUCH";

export const PAROLI_DEFAULT_MODE: ProgressionMode = "adaptive_regime";

export const PROGRESSION_MODES: readonly ProgressionMode[] = [
  "adaptive_regime",
  "paroli_cushion",
  "cross_physics_smash",
  "tri_cushion",
  "widening_funnel",
  "classic_tail",
  "parachute_skim",
];

export const PROGRESSION_LABEL: Record<ProgressionMode, string> = {
  adaptive_regime: "Adaptive Regime",
  paroli_cushion: "Paroli x Cushion",
  cross_physics_smash: "Cross-Physics Smash",
  tri_cushion: "3-Leg Tri-Cushion",
  widening_funnel: "Widening Funnel",
  classic_tail: "Classic Tail Sniper",
  parachute_skim: "Parachute Skim",
};

export const PROGRESSION_HINT: Record<ProgressionMode, string> = {
  adaptive_regime:
    "Flagship Asymmetric Funnel: 40%/50% Step-1 door-opener -> Momentum Cross-Physics Smash OR 50% Cluster Accelerator -> Step-3 10-Digit Cushion (1 win clears 3x-7x losses).",
  paroli_cushion: "100% digit coverage after Step 1: simultaneous Over 3 + Under 6 lock.",
  cross_physics_smash: "Step 1 digit win splits house payout across Over 3 + 5-tick ONETOUCH.",
  tri_cushion: "Step 1 payout funds Over 2 + Under 7 + Over 4 on one tick.",
  widening_funnel: "Step 1 win widens Step 2 to a half-board single contract (Over 4 / Under 5).",
  classic_tail: "Every step repeats the Step-1 tail contract at compounded house money.",
  parachute_skim: "Zero-risk Step 2: principal is locked immediately after Step 1 and only banked profit rolls.",
};

/** Live-calibrated Deriv payouts for 3-digit, 4-digit, 5-digit, 6-digit cushion, 7-digit, and 5t ONETOUCH. */
export const PAROLI_TAIL_MULTIPLE = 3.2;
export const PAROLI_TIER40_MULTIPLE = 2.43;
export const PAROLI_HALF_MULTIPLE = 1.95;
export const PAROLI_CUSHION_MULTIPLE = 1.63;
export const PAROLI_TRI_OUTER_MULTIPLE = 1.39;

export const PAROLI_DEFAULT_CLUSTER = 4;
export const PAROLI_MIN_CLUSTER = 2;
export const PAROLI_MAX_CLUSTER = 12;
export const PAROLI_DEFAULT_CENTER = 6;
export const PAROLI_MIN_CENTER = 3;
export const PAROLI_MAX_CENTER = 15;
export const PAROLI_AUTO_TP_FLOOR = 1;

export function clampCluster(value: number): number {
  return Math.round(clamp(value, PAROLI_MIN_CLUSTER, PAROLI_MAX_CLUSTER));
}

export function clampCenter(value: number): number {
  return Math.round(clamp(value, PAROLI_MIN_CENTER, PAROLI_MAX_CENTER));
}

export function modeSteps(mode: ProgressionMode, steps: number): number {
  if (
    mode === "cross_physics_smash" ||
    mode === "tri_cushion" ||
    mode === "paroli_cushion" ||
    mode === "parachute_skim"
  ) {
    return 2;
  }
  return clampSteps(steps);
}

export function modeAllowsThirdStep(mode: ProgressionMode): boolean {
  return mode === "adaptive_regime" || mode === "widening_funnel" || mode === "classic_tail";
}

/** Consecutive cluster counters used by the Step-2 radar scan. */
export interface ClusterState {
  /** Consecutive digits in 0-4 (feeds Over 4). */
  lowStreak: number;
  /** Consecutive digits in 5-9 (feeds Under 5). */
  highStreak: number;
  /** Consecutive ticks without a 4 or a 5 (feeds the cushion lock). */
  centerDrought: number;
}

export function emptyCluster(): ClusterState {
  return { lowStreak: 0, highStreak: 0, centerDrought: 0 };
}

export function advanceCluster(previous: ClusterState, digit: number | null): ClusterState {
  if (digit === null) return previous;
  return {
    lowStreak: digit <= 4 ? previous.lowStreak + 1 : 0,
    highStreak: digit >= 5 ? previous.highStreak + 1 : 0,
    centerDrought: digit === 4 || digit === 5 ? 0 : previous.centerDrought + 1,
  };
}

export function seedClusters(quotes: readonly number[], decimals: number): ClusterState {
  let state = emptyCluster();
  for (const quote of quotes) {
    const digit = digitFromQuote(quote, decimals);
    if (digit !== null) state = advanceCluster(state, digit);
  }
  return state;
}

export interface LegRequest {
  contract: DigitContract;
  barrier: string;
  stake: number;
  label: string;
}

export interface ModeLeg extends LegRequest {
  payout: number;
}

export interface ModeStep {
  step: number;
  legs: ModeLeg[];
  stake: number;
  payout: number;
  profit: number;
  cumulativeStake: number;
  cumulativePayout: number;
}

export interface ModePlan {
  mode: ProgressionMode;
  tier: Step1Tier;
  regime: Step2Regime;
  parachuteShield: boolean;
  baseStake: number;
  steps: ModeStep[];
  totalSteps: number;
  netProfit: number;
  /** Cushion floor or single-leg rescue payout minus initial base stake. */
  guaranteedNet: number;
  /** How many full baseStake losses 1 winning burst clears (guaranteed floor vs peak overlap). */
  floorLossesCleared: number;
  peakLossesCleared: number;
  maxRisk: number;
  step2MissPnL: number;
  step2MissLabel: string;
  roiPct: number;
  autoStopLoss: number;
  autoTakeProfit: number;
}

export function legMultiple(contract: DigitContract, barrier: string): number {
  if (contract === "ONETOUCH") return PAROLI_TOUCH_MIN_MULTIPLE;
  if ((contract === "DIGITOVER" && barrier === "6") || (contract === "DIGITUNDER" && barrier === "3")) {
    return PAROLI_TAIL_MULTIPLE;
  }
  if ((contract === "DIGITOVER" && barrier === "5") || (contract === "DIGITUNDER" && barrier === "4")) {
    return PAROLI_TIER40_MULTIPLE;
  }
  if ((contract === "DIGITOVER" && barrier === "4") || (contract === "DIGITUNDER" && barrier === "5")) {
    return PAROLI_HALF_MULTIPLE;
  }
  if ((contract === "DIGITOVER" && barrier === "2") || (contract === "DIGITUNDER" && barrier === "7")) {
    return PAROLI_TRI_OUTER_MULTIPLE;
  }
  return PAROLI_CUSHION_MULTIPLE;
}

export function sanitizeDigitBarrier(raw: string | number): string {
  const parsed = Math.round(clamp(Number(raw), 0, 9));
  return String(parsed);
}

/**
 * Sanitizes an ONETOUCH offset via Math.abs(parseFloat(String(raw))) before prefixing + or -,
 * enforcing offset >= pipSize * 25 and preventing malformed "-+0.42" strings.
 */
export function sanitizeTouchOffset(raw: unknown, pipSize: number): number {
  const text = String(raw ?? "").trim().replace(/^[+-]+/, "");
  const parsed = Math.abs(Number.parseFloat(text));
  const safePip = Number.isFinite(pipSize) && pipSize > 0 ? pipSize : 0.01;
  const minOffset = safePip * 25;
  return Number.isFinite(parsed) && parsed > 0 ? Math.max(minOffset, parsed) : minOffset;
}

export function formatTouchBarrier(
  raw: unknown,
  pipSize: number,
  decimals: number,
  direction: 1 | -1,
): string {
  const safeOffset = sanitizeTouchOffset(raw, pipSize);
  const places = Math.round(clamp(decimals, 2, 4));
  return (direction >= 0 ? "+" : "-") + safeOffset.toFixed(places);
}

export function step1LegRequest(tier: Step1Tier, tail: ParoliTail, stake: number): LegRequest {
  const barriers = tierBarriers(tier);
  const cleanStake = round2(stake);
  return tail === "over"
    ? {
        contract: "DIGITOVER",
        barrier: barriers.over,
        stake: cleanStake,
        label: tierTailShort(tier, "over"),
      }
    : {
        contract: "DIGITUNDER",
        barrier: barriers.under,
        stake: cleanStake,
        label: tierTailShort(tier, "under"),
      };
}

export function tailLegRequest(tail: ParoliTail, stake: number): LegRequest {
  return step1LegRequest("30", tail, stake);
}

export function halfLegRequest(tail: ParoliTail, stake: number): LegRequest {
  return step1LegRequest("50", tail, stake);
}

export function crossPhysicsStakeSplit(
  step1Payout: number,
  reinvestPct = 100,
): { touchStake: number; digitStake: number; unspent: number; dualLeg: boolean } {
  const pct = clampReinvestPct(reinvestPct);
  if (step1Payout < PAROLI_MIN_STAKE * 2 - 1e-9) {
    const single = round2(Math.max(PAROLI_MIN_STAKE, step1Payout));
    return {
      touchStake: 0,
      digitStake: single,
      unspent: round2(Math.max(0, step1Payout - single)),
      dualLeg: false,
    };
  }
  const budget = round2(clamp(round2(step1Payout * (pct / 100)), PAROLI_MIN_STAKE * 2, step1Payout));
  const rawTouch = round2(Math.max(PAROLI_MIN_STAKE, Number((budget * 0.3125).toFixed(2))));
  const touchStake = round2(Math.min(round2(budget - PAROLI_MIN_STAKE), rawTouch));
  const digitStake = round2(Math.max(PAROLI_MIN_STAKE, Number((budget - touchStake).toFixed(2))));
  return {
    touchStake,
    digitStake,
    unspent: round2(Math.max(0, step1Payout - touchStake - digitStake)),
    dualLeg: true,
  };
}

/**
 * Splits house-money payout across DIGITOVER 3 + DIGITUNDER 6 (100% digit coverage):
 * - $0.85 -> $0.43 Over 3 + $0.42 Under 6 (+$0.33/+$0.35 floor, +$1.03 overlap)
 * - $0.70 -> $0.35 Over 3 + $0.35 Under 6 (+$0.21 floor, +$0.78 overlap)
 * - $1.66 (Step 3 of 40%->50% Funnel) -> $0.83 Over 3 + $0.83 Under 6 (+$1.00 guaranteed floor, +$2.35 overlap!)
 */
export function cushionStakeSplit(
  housePayout: number,
  reinvestPct = 100,
): { over3Stake: number; under6Stake: number; unspent: number; dualLeg: boolean } {
  const pct = clampReinvestPct(reinvestPct);
  if (housePayout < PAROLI_MIN_STAKE * 2 - 1e-9) {
    const single = round2(Math.max(PAROLI_MIN_STAKE, housePayout));
    return {
      over3Stake: single,
      under6Stake: 0,
      unspent: round2(Math.max(0, housePayout - single)),
      dualLeg: false,
    };
  }
  const budget = round2(clamp(round2(housePayout * (pct / 100)), PAROLI_MIN_STAKE * 2, housePayout));
  const over3Stake = round2(Math.ceil((budget / 2 - 1e-9) * 100) / 100);
  const under6Stake = round2(Math.max(PAROLI_MIN_STAKE, budget - over3Stake));
  return {
    over3Stake,
    under6Stake,
    unspent: round2(Math.max(0, housePayout - over3Stake - under6Stake)),
    dualLeg: true,
  };
}

export function triCushionStakeSplit(step1Payout: number): { triLegStake: number; unspent: number; usable: boolean } {
  if (step1Payout < 1.05) return { triLegStake: 0.35, unspent: 0, usable: false };
  const triLegStake = round2(Math.floor((step1Payout / 3) * 100) / 100);
  const safeLeg = Math.max(PAROLI_MIN_STAKE, triLegStake);
  return {
    triLegStake: safeLeg,
    unspent: round2(Math.max(0, step1Payout - safeLeg * 3)),
    usable: true,
  };
}

/**
 * Computes deployable Step-2 house-money budget when Principal Parachute Shield is enabled:
 * If Step 1 paid >= baseStake + $0.35 (e.g. $0.85 on $0.35 base -> $0.50 pure profit),
 * locks the entire $0.35 baseStake immediately so Step 2 risks $0.00 of principal!
 */
export function parachuteRollBudget(step1Payout: number, baseStake: number, parachuteShield: boolean): {
  deployable: number;
  lockedPrincipal: number;
} {
  if (!parachuteShield) return { deployable: round2(step1Payout), lockedPrincipal: 0 };
  const pureProfit = round2(step1Payout - baseStake);
  if (pureProfit >= PAROLI_MIN_STAKE - 1e-9) {
    return { deployable: pureProfit, lockedPrincipal: round2(baseStake) };
  }
  return { deployable: round2(step1Payout), lockedPrincipal: 0 };
}

export function step2Requests(
  mode: ProgressionMode,
  tail: ParoliTail,
  step1Payout: number,
  baseStake: number,
  reinvestPct: number,
  regime: Step2Regime = "chop",
  totalSteps = 2,
  parachuteShield = false,
): LegRequest[] {
  const pct = clampReinvestPct(reinvestPct);
  if (mode === "adaptive_regime") {
    const { deployable } = parachuteRollBudget(step1Payout, baseStake, parachuteShield);
    if (regime === "momentum" && deployable >= PAROLI_MIN_STAKE * 2 - 1e-9) {
      const split = crossPhysicsStakeSplit(deployable, pct);
      return [
        { contract: "DIGITOVER", barrier: "3", stake: split.digitStake, label: "Over 3" },
        { contract: "ONETOUCH", barrier: "", stake: split.touchStake, label: "ONETOUCH" },
      ];
    }
    // 3-Step Asymmetric Funnel in Chop (or Parachute Shield roll):
    // Step 2 accelerates house money via a 40% (under Parachute $0.50 -> $1.22) or 50% ($0.85 -> $1.66) leg
    // so Step 3 deploys $1.22-$1.66 into a 100%-guaranteed 10-Digit Cushion (clearing 3x-6.7x losses!).
    if (totalSteps >= 3) {
      const stake = round2(Math.min(deployable, Math.max(PAROLI_MIN_STAKE, deployable * (pct / 100))));
      if (parachuteShield && deployable < PAROLI_MIN_STAKE * 2) {
        return [step1LegRequest("40", tail, stake)];
      }
      return [halfLegRequest(tail, stake)];
    }
    const split = cushionStakeSplit(deployable, pct);
    if (!split.dualLeg) {
      return [halfLegRequest(tail, split.over3Stake)];
    }
    return [
      { contract: "DIGITOVER", barrier: "3", stake: split.over3Stake, label: "Over 3" },
      { contract: "DIGITUNDER", barrier: "6", stake: split.under6Stake, label: "Under 6" },
    ];
  }
  if (mode === "cross_physics_smash") {
    const split = crossPhysicsStakeSplit(step1Payout, pct);
    if (!split.dualLeg) {
      return [{ contract: "DIGITOVER", barrier: "3", stake: split.digitStake, label: "Over 3" }];
    }
    return [
      { contract: "DIGITOVER", barrier: "3", stake: split.digitStake, label: "Over 3" },
      { contract: "ONETOUCH", barrier: "", stake: split.touchStake, label: "ONETOUCH" },
    ];
  }
  if (mode === "tri_cushion") {
    const split = triCushionStakeSplit(step1Payout);
    if (!split.usable) {
      const fallback = cushionStakeSplit(step1Payout, pct);
      if (!fallback.dualLeg) {
        return [{ contract: "DIGITOVER", barrier: "3", stake: fallback.over3Stake, label: "Over 3" }];
      }
      return [
        { contract: "DIGITOVER", barrier: "3", stake: fallback.over3Stake, label: "Over 3" },
        { contract: "DIGITUNDER", barrier: "6", stake: fallback.under6Stake, label: "Under 6" },
      ];
    }
    return [
      { contract: "DIGITOVER", barrier: "2", stake: split.triLegStake, label: "Over 2" },
      { contract: "DIGITUNDER", barrier: "7", stake: split.triLegStake, label: "Under 7" },
      { contract: "DIGITOVER", barrier: "4", stake: split.triLegStake, label: "Over 4" },
    ];
  }
  if (mode === "paroli_cushion") {
    const split = cushionStakeSplit(step1Payout, pct);
    if (!split.dualLeg) {
      return [{ contract: "DIGITOVER", barrier: "3", stake: split.over3Stake, label: "Over 3" }];
    }
    return [
      { contract: "DIGITOVER", barrier: "3", stake: split.over3Stake, label: "Over 3" },
      { contract: "DIGITUNDER", barrier: "6", stake: split.under6Stake, label: "Under 6" },
    ];
  }
  if (mode === "parachute_skim") {
    const pureProfit = round2((step1Payout - clampStake(baseStake)) * (pct / 100));
    const safeProfit = round2(Math.min(step1Payout, Math.max(PAROLI_MIN_STAKE, pureProfit)));
    return [halfLegRequest(tail, safeProfit)];
  }
  if (mode === "classic_tail") return [tailLegRequest(tail, Math.min(step1Payout, stepStakeFor(step1Payout, pct)))];
  return [halfLegRequest(tail, Math.min(step1Payout, stepStakeFor(step1Payout, pct)))];
}

export function step3Requests(
  mode: ProgressionMode,
  tail: ParoliTail,
  step2Payout: number,
  reinvestPct: number,
  tier: Step1Tier = "30",
): LegRequest[] {
  if (mode === "adaptive_regime") {
    // Step 3 locks accumulated house money across the 10-Digit Cushion (Over 3 + Under 6)
    // so 100% of digits 0-9 finish green with 3x-7x base-loss-clearing asymmetry!
    const split = cushionStakeSplit(step2Payout, reinvestPct);
    if (split.dualLeg) {
      return [
        { contract: "DIGITOVER", barrier: "3", stake: split.over3Stake, label: "Over 3" },
        { contract: "DIGITUNDER", barrier: "6", stake: split.under6Stake, label: "Under 6" },
      ];
    }
    return [halfLegRequest(tail, split.over3Stake)];
  }
  return [step1LegRequest(tier, tail, Math.min(step2Payout, stepStakeFor(step2Payout, reinvestPct)))];
}

/** Auto target: max(1.00, quarter-rounded 2x the expected burst profit). */
export function modeAutoTakeProfit(netBurstProfit: number): number {
  return Math.max(PAROLI_AUTO_TP_FLOOR, roundQuarter(Math.max(0, netBurstProfit) * PAROLI_TP_MULTIPLE));
}

export function buildModePlan(
  mode: ProgressionMode,
  baseStake: number,
  steps: number,
  reinvestPct: number,
  tail: ParoliTail = "over",
  tier: Step1Tier = "30",
  regime: Step2Regime = "chop",
  parachuteShield = false,
): ModePlan {
  const totalSteps = modeSteps(mode, steps);
  const safeBase = clampStakeForTier(baseStake, tier, totalSteps);
  const pct = clampReinvestPct(reinvestPct);
  const effectiveRegime: Step2Regime =
    mode === "cross_physics_smash" ? "momentum" : mode === "adaptive_regime" ? regime : "chop";
  const useParachute = mode === "adaptive_regime" && parachuteShield;
  const planSteps: ModeStep[] = [];
  let cumulativeStake = 0;
  let cumulativePayout = 0;

  const pushStep = (step: number, requests: LegRequest[]): void => {
    const legs: ModeLeg[] = requests.map((request) => ({
      ...request,
      payout: round2(request.stake * legMultiple(request.contract, request.barrier)),
    }));
    const stake = round2(legs.reduce((sum, leg) => sum + leg.stake, 0));
    const payout = round2(legs.reduce((sum, leg) => sum + leg.payout, 0));
    cumulativeStake = round2(cumulativeStake + stake);
    cumulativePayout = round2(cumulativePayout + payout);
    planSteps.push({
      step,
      legs,
      stake,
      payout,
      profit: round2(payout - stake),
      cumulativeStake,
      cumulativePayout,
    });
  };

  pushStep(1, [step1LegRequest(tier, tail, safeBase)]);
  const step1 = planSteps[0];
  pushStep(2, step2Requests(mode, tail, step1.payout, safeBase, pct, effectiveRegime, totalSteps, useParachute));
  const step2 = planSteps[1];
  if (totalSteps >= 3) {
    pushStep(3, step3Requests(mode, tail, step2.payout, pct, tier));
  }
  const finalStep = planSteps[planSteps.length - 1];

  const unspentStep1 = round2(Math.max(0, step1.payout - step2.stake));
  const unspentStep2 = totalSteps >= 3 ? round2(Math.max(0, step2.payout - (planSteps[2]?.stake ?? 0))) : 0;

  const finalIsDualCushion =
    finalStep.legs.length === 2 &&
    finalStep.legs.every((leg) => leg.contract === "DIGITOVER" || leg.contract === "DIGITUNDER");

  const netProfit =
    totalSteps >= 3
      ? round2(finalStep.payout + unspentStep2 + unspentStep1 - safeBase)
      : round2(step2.payout + unspentStep1 - safeBase);

  const guaranteedNet = finalIsDualCushion
    ? round2(
        Math.min(...finalStep.legs.map((leg) => leg.payout)) +
          (totalSteps >= 3 ? unspentStep2 : 0) +
          unspentStep1 -
          safeBase,
      )
    : netProfit;

  const isStep2DualCushion = totalSteps === 2 && finalIsDualCushion;
  const step2MissPnL = isStep2DualCushion ? guaranteedNet : round2(unspentStep1 - safeBase);
  const step2MissLabel = isStep2DualCushion
    ? "+$" + Math.abs(guaranteedNet).toFixed(2) + " 10-digit lock"
    : Math.abs(step2MissPnL) < 0.005
      ? "$0.00 free-shot"
      : (step2MissPnL > 0 ? "+$" : "-$") + Math.abs(step2MissPnL).toFixed(2);

  const floorLossesCleared = safeBase > 0 ? round2(Math.max(0, guaranteedNet) / safeBase) : 0;
  const peakLossesCleared = safeBase > 0 ? round2(Math.max(0, netProfit) / safeBase) : 0;

  return {
    mode,
    tier,
    regime: effectiveRegime,
    parachuteShield: useParachute,
    baseStake: safeBase,
    steps: planSteps,
    totalSteps,
    netProfit,
    guaranteedNet,
    floorLossesCleared,
    peakLossesCleared,
    maxRisk: safeBase,
    step2MissPnL,
    step2MissLabel,
    roiPct: safeBase > 0 ? round2((netProfit / safeBase) * 100) : 0,
    autoStopLoss: autoStopLoss(safeBase),
    autoTakeProfit: modeAutoTakeProfit(finalIsDualCushion ? round2(0.8 * guaranteedNet + 0.2 * netProfit) : netProfit),
  };
}

/* ------------------------------------------------------------------ */
/* Regime-Adaptive Microstructure & Exact Multi-Leg Settlement Math    */
/* ------------------------------------------------------------------ */

export function quotesAtr15(quotes: readonly number[]): number {
  if (quotes.length < 2) return 0;
  const changes: number[] = [];
  for (let index = 1; index < quotes.length; index += 1) {
    changes.push(Math.abs(quotes[index] - quotes[index - 1]));
  }
  const tail = changes.slice(-15);
  return tail.length ? tail.reduce((sum, value) => sum + value, 0) / tail.length : 0;
}

export interface SymbolMicrostructure {
  symbol: string;
  atr15: number;
  impulse3: number;
  impulseRatio: number;
  efficiencyRatio3: number;
  direction: 1 | -1;
  qualifiesMomentum: boolean;
}

export function inspectSymbolImpulse(symbol: string, quotes: readonly number[]): SymbolMicrostructure {
  if (quotes.length < 4) {
    return {
      symbol,
      atr15: 0,
      impulse3: 0,
      impulseRatio: 0,
      efficiencyRatio3: 0,
      direction: 1,
      qualifiesMomentum: false,
    };
  }
  const atr15 = quotesAtr15(quotes);
  const spot = quotes[quotes.length - 1];
  const spot3TicksAgo = quotes[quotes.length - 4];
  const signedDelta = spot - spot3TicksAgo;
  const absImpulse = Math.abs(signedDelta);
  let path3 = 0;
  for (let index = quotes.length - 3; index < quotes.length; index += 1) {
    path3 += Math.abs(quotes[index] - quotes[index - 1]);
  }
  const efficiencyRatio3 = path3 > 0 ? absImpulse / path3 : 0;
  const impulseRatio = atr15 > 0 ? absImpulse / atr15 : 0;
  const qualifiesMomentum =
    atr15 > 0 &&
    absImpulse >= atr15 * PAROLI_IMPULSE_ATR_MULTIPLE &&
    efficiencyRatio3 >= PAROLI_IMPULSE_MIN_ER3;
  return {
    symbol,
    atr15,
    impulse3: absImpulse,
    impulseRatio,
    efficiencyRatio3,
    direction: signedDelta >= 0 ? 1 : -1,
    qualifiesMomentum,
  };
}

export interface FeedMeta {
  decimals: number;
  centerDrought: number;
  ready: boolean;
}

export interface AdaptiveRegimeRoute {
  regime: Step2Regime;
  symbol: string;
  direction: 1 | -1;
  atr15: number;
  impulseRatio: number;
  efficiencyRatio3: number;
  offset: number;
  barrier: string;
  decimals: number;
  pipSize: number;
  centerDrought: number;
}

/**
 * Inspects all 5 live 1HZ tick buffers:
 * - Routes into "momentum" (Cross-Physics Smash) if any live symbol exhibits
 *   Math.abs(spot - spot3TicksAgo) >= atr15 * 1.50 and efficiencyRatio3 >= 0.65.
 * - Otherwise routes into "chop" (Asymmetric Funnel / 10-Digit Cushion) on the optimal feed.
 */
export function evaluateMomentumRegime(
  hzSymbols: readonly string[],
  feeds: Record<string, FeedMeta | undefined>,
  quoteBuffers: Record<string, readonly number[] | undefined>,
  fallbackSymbol: string,
): AdaptiveRegimeRoute {
  let bestMomentum: SymbolMicrostructure | null = null;
  let bestChopSymbol = fallbackSymbol;
  let bestCenterDrought = -1;

  for (const symbol of hzSymbols) {
    const meta = feeds[symbol];
    const quotes = quoteBuffers[symbol] ?? [];
    if (meta?.ready && meta.centerDrought > bestCenterDrought) {
      bestCenterDrought = meta.centerDrought;
      bestChopSymbol = symbol;
    }
    if (quotes.length < 4) continue;
    const scan = inspectSymbolImpulse(symbol, quotes);
    if (scan.qualifiesMomentum && (!bestMomentum || scan.impulseRatio > bestMomentum.impulseRatio)) {
      bestMomentum = scan;
    }
  }

  const chosenSymbol = bestMomentum ? bestMomentum.symbol : bestChopSymbol;
  const meta = feeds[chosenSymbol];
  const decimals = meta?.decimals ?? 2;
  const pipSize = Number((10 ** -decimals).toFixed(decimals));
  const rawAtr = bestMomentum ? bestMomentum.atr15 : quotesAtr15(quoteBuffers[chosenSymbol] ?? []);
  const safeAtr = rawAtr > 0 ? rawAtr : pipSize * 20;
  const direction: 1 | -1 = bestMomentum ? bestMomentum.direction : 1;
  const offset = sanitizeTouchOffset(safeAtr * 2.0, pipSize);
  const barrier = formatTouchBarrier(offset, pipSize, decimals, direction);

  return {
    regime: bestMomentum ? "momentum" : "chop",
    symbol: chosenSymbol,
    direction,
    atr15: safeAtr,
    impulseRatio: bestMomentum ? round2(bestMomentum.impulseRatio) : 0,
    efficiencyRatio3: bestMomentum ? round2(bestMomentum.efficiencyRatio3) : 0,
    offset,
    barrier,
    decimals,
    pipSize,
    centerDrought: Math.max(0, meta?.centerDrought ?? 0),
  };
}

export interface SettledLegSummary {
  step: number;
  stake: number;
  collected: number;
  status: "open" | "won" | "lost";
}

/**
 * Computes exact netBurstPnl strictly from actual settled contract payouts:
 *   sumOfSettledStep2Collected + unspentStep1 - initialStep1Stake
 * (and telescopes identically across Step 3 when executed).
 */
export function computeSettledBurstPnl(
  legs: readonly SettledLegSummary[],
  fallbackInitialStake: number,
): number {
  const step1Legs = legs.filter((leg) => leg.step === 1);
  const initialStep1Stake =
    step1Legs.length > 0
      ? round2(step1Legs.reduce((sum, leg) => sum + leg.stake, 0))
      : round2(fallbackInitialStake);

  if (step1Legs.length === 0) return 0;
  const step1Won = step1Legs.every((leg) => leg.status === "won");
  if (!step1Won) return round2(-initialStep1Stake);

  const step1Collected = round2(
    step1Legs.reduce((sum, leg) => sum + (leg.status === "won" ? leg.collected : 0), 0),
  );
  const step2Legs = legs.filter((leg) => leg.step === 2);
  if (step2Legs.length === 0) {
    return round2(step1Collected - initialStep1Stake);
  }

  const step2TotalStake = round2(step2Legs.reduce((sum, leg) => sum + leg.stake, 0));
  const unspentStep1 = round2(Math.max(0, step1Collected - step2TotalStake));
  const sumOfSettledStep2Collected = round2(
    step2Legs.reduce((sum, leg) => sum + (leg.status === "won" ? leg.collected : 0), 0),
  );

  const step3Legs = legs.filter((leg) => leg.step === 3);
  if (step3Legs.length === 0) {
    return round2(sumOfSettledStep2Collected + unspentStep1 - initialStep1Stake);
  }

  const step3TotalStake = round2(step3Legs.reduce((sum, leg) => sum + leg.stake, 0));
  const unspentStep2 = round2(Math.max(0, sumOfSettledStep2Collected - step3TotalStake));
  const sumOfSettledStep3Collected = round2(
    step3Legs.reduce((sum, leg) => sum + (leg.status === "won" ? leg.collected : 0), 0),
  );
  return round2(sumOfSettledStep3Collected + unspentStep2 + unspentStep1 - initialStep1Stake);
}

export function houseMoneyFreeRolls(sessionPnl: number, baseStake: number): number {
  const safeBase = Math.max(PAROLI_MIN_STAKE, baseStake);
  if (!Number.isFinite(sessionPnl) || sessionPnl <= 0) return 0;
  return Math.max(0, Math.floor((sessionPnl + 1e-9) / safeBase));
}

export interface Step2RadarCard {
  symbol: string;
  enabled: boolean;
  ready: boolean;
  order: number;
  lowStreak: number;
  highStreak: number;
  centerDrought: number;
  high: number;
  low: number;
}

export interface Step2Trigger {
  symbol: string;
  /** "cushion" fires both legs; "over"/"under" pick the single Step-2 leg. */
  kind: "cushion" | "over" | "under";
  metric: number;
}

export interface Step2Options {
  clusterThreshold: number;
  centerThreshold: number;
  droughtThreshold: number;
  direction: ParoliDirection;
  /** False only for the manual override, which fires the strongest card immediately. */
  requireThreshold?: boolean;
}

/**
 * Step-2 cross-symbol scan. The first eligible card to satisfy the mode's
 * condition wins; ties fall back to pool order, then the Over side.
 */
export function pickStep2Trigger(
  cards: readonly Step2RadarCard[],
  mode: ProgressionMode,
  options: Step2Options,
): Step2Trigger | null {
  const requireThreshold = options.requireThreshold !== false;
  const eligible = cards.filter((card) => card.enabled && card.ready).sort((a, b) => a.order - b.order);
  if (eligible.length === 0) return null;

  if (mode === "paroli_cushion") {
    const limit = requireThreshold ? clampCenter(options.centerThreshold) : 0;
    let best: Step2RadarCard | null = null;
    for (const card of eligible) {
      if (card.centerDrought >= limit && (!best || card.centerDrought > best.centerDrought)) best = card;
    }
    return best ? { symbol: best.symbol, kind: "cushion", metric: best.centerDrought } : null;
  }

  if (mode === "classic_tail") {
    const limit = requireThreshold ? clampThreshold(options.droughtThreshold) : 0;
    let best: { card: Step2RadarCard; kind: "over" | "under"; metric: number } | null = null;
    for (const card of eligible) {
      if (directionAllows(options.direction, "over") && card.high >= limit && (!best || card.high > best.metric)) {
        best = { card, kind: "over", metric: card.high };
      }
      if (directionAllows(options.direction, "under") && card.low >= limit && (!best || card.low > best.metric)) {
        best = { card, kind: "under", metric: card.low };
      }
    }
    return best ? { symbol: best.card.symbol, kind: best.kind, metric: best.metric } : null;
  }

  const limit = requireThreshold ? clampCluster(options.clusterThreshold) : 0;
  let best: { card: Step2RadarCard; kind: "over" | "under"; metric: number } | null = null;
  for (const card of eligible) {
    if (directionAllows(options.direction, "over") && card.lowStreak >= limit && (!best || card.lowStreak > best.metric)) {
      best = { card, kind: "over", metric: card.lowStreak };
    }
    if (directionAllows(options.direction, "under") && card.highStreak >= limit && (!best || card.highStreak > best.metric)) {
      best = { card, kind: "under", metric: card.highStreak };
    }
  }
  return best ? { symbol: best.card.symbol, kind: best.kind, metric: best.metric } : null;
}
