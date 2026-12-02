import type { Quote } from "@/deriv";

export const COMBINATORIAL_SYMBOLS = ["1HZ10V", "1HZ25V", "1HZ50V", "1HZ75V", "1HZ100V"] as const;
export type CombinatorialSymbol = (typeof COMBINATORIAL_SYMBOLS)[number];
export type MatchCount = 3 | 4 | 5;
export type MatchSelectionMode = "hot" | "longest-drought";
export type ShieldKey = "UNDER7" | "OVER2" | "UNDER8" | "OVER1";
export type MatchContract = "DIGITMATCH";
export type ShieldContract = "DIGITOVER" | "DIGITUNDER";

export const COMBINATORIAL_MIN_STAKE = 0.35;
export const COMBINATORIAL_HISTORY_LIMIT = 100;
export const COMBINATORIAL_READY_TICKS = 25;
export const COMBINATORIAL_SIGNAL_DROUGHT = 8;

export interface DigitProfile {
  symbol: string;
  decimals: number;
  samples: number;
  latestDigit: number | null;
  frequencies: number[];
  ticksSinceLastSeen: number[];
  recentDigits: number[];
}

export interface ShieldOption {
  key: ShieldKey;
  contract: ShieldContract;
  barrier: "1" | "2" | "7" | "8";
  coverage: 70 | 80;
  coveredDigits: readonly number[];
}

export const COMBINATORIAL_SHIELDS: readonly ShieldOption[] = [
  { key: "UNDER7", contract: "DIGITUNDER", barrier: "7", coverage: 70, coveredDigits: [0, 1, 2, 3, 4, 5, 6] },
  { key: "OVER2", contract: "DIGITOVER", barrier: "2", coverage: 70, coveredDigits: [3, 4, 5, 6, 7, 8, 9] },
  { key: "UNDER8", contract: "DIGITUNDER", barrier: "8", coverage: 80, coveredDigits: [0, 1, 2, 3, 4, 5, 6, 7] },
  { key: "OVER1", contract: "DIGITOVER", barrier: "1", coverage: 80, coveredDigits: [2, 3, 4, 5, 6, 7, 8, 9] },
];

export interface CombinatorialSettings {
  matchCount: MatchCount;
  baseStake: number;
  shieldStake: number;
  martingaleEnabled: boolean;
  martingaleMultiplier: 1.5 | 2;
  maxMartingaleSteps: number;
  matchSelectionMode: MatchSelectionMode;
  doubleJackpotLock: boolean;
  proportionalShield: boolean;
  barrierOptimizer: boolean;
  coldSymbolRotation: boolean;
  trailingProfitLock: boolean;
  stopLoss: number;
  takeProfit: number;
}

export interface MeshLegPlan {
  role: "match" | "shield";
  symbol: string;
  contract: MatchContract | ShieldContract;
  barrier: string;
  stake: number;
  label: string;
}

export interface CombinatorialPlan {
  symbol: string;
  matchCount: MatchCount;
  matchDigits: number[];
  shield: ShieldOption;
  matchStake: number;
  shieldStake: number;
  totalOutlay: number;
  legs: MeshLegPlan[];
}

export interface MartingaleState {
  step: number;
}

export interface SymbolColdState {
  consecutiveLosses: number;
  cooldownRoundsRemaining: number;
}

export type SymbolColdLedger = ReadonlyMap<string, SymbolColdState>;

export interface TrailingProfitState {
  peakPnl: number;
  armed: boolean;
  triggered: boolean;
}

export function roundMoney(value: number): number {
  return Number.isFinite(value) ? Math.round((value + Number.EPSILON) * 100) / 100 : 0;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function decimalsForPip(pip: number): number {
  if (!Number.isFinite(pip) || pip <= 0) return 2;
  return clamp(Math.round(-Math.log10(pip)), 0, 8);
}

export function digitForQuote(quote: number, decimals: number): number {
  const text = quote.toFixed(decimals);
  const digit = Number(text.charAt(text.length - 1));
  return Number.isInteger(digit) && digit >= 0 && digit <= 9 ? digit : 0;
}

export function analyzeDigitProfile(
  symbol: string,
  quotes: readonly number[],
  decimals: number,
): DigitProfile {
  const recentQuotes = quotes.filter((quote) => Number.isFinite(quote) && quote > 0).slice(-COMBINATORIAL_HISTORY_LIMIT);
  const recentDigits = recentQuotes.map((quote) => digitForQuote(quote, decimals));
  const frequencies = Array.from({ length: 10 }, (_, digit) => recentDigits.filter((item) => item === digit).length);
  const lastIndexByDigit = Array.from({ length: 10 }, (_, digit) => recentDigits.lastIndexOf(digit));
  const ticksSinceLastSeen = lastIndexByDigit.map((index) => (index < 0 ? recentDigits.length : recentDigits.length - 1 - index));
  return {
    symbol,
    decimals,
    samples: recentDigits.length,
    latestDigit: recentDigits.length > 0 ? recentDigits[recentDigits.length - 1] : null,
    frequencies,
    ticksSinceLastSeen,
    recentDigits,
  };
}

export function rankMeshDigits(
  profile: DigitProfile,
  mode: MatchSelectionMode,
  allowedDigits: readonly number[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
): number[] {
  const allowed = [...new Set(allowedDigits)].filter((digit) => Number.isInteger(digit) && digit >= 0 && digit <= 9);
  return allowed.sort((a, b) => {
    if (mode === "longest-drought") {
      return profile.ticksSinceLastSeen[b] - profile.ticksSinceLastSeen[a] ||
        profile.frequencies[a] - profile.frequencies[b] || a - b;
    }
    return profile.frequencies[b] - profile.frequencies[a] ||
      profile.ticksSinceLastSeen[a] - profile.ticksSinceLastSeen[b] || a - b;
  });
}

export function selectShieldAnchor(
  profile: DigitProfile,
  mode: MatchSelectionMode,
  doubleJackpotLock: boolean,
): number | null {
  const ranked = rankMeshDigits(profile, mode);
  if (ranked.length === 0) return null;
  if (!doubleJackpotLock) return ranked[0];
  return ranked[0];
}

export function estimateShieldHouseVig(quote: Quote, coveragePercent: number): number {
  if (!Number.isFinite(quote.ask) || quote.ask <= 0 || !Number.isFinite(quote.payout) || quote.payout <= 0) {
    return Number.POSITIVE_INFINITY;
  }
  const fairReturnPerStake = (coveragePercent / 100) * quote.payout / quote.ask;
  const vig = 1 - fairReturnPerStake;
  return Number.isFinite(vig) ? vig : Number.POSITIVE_INFINITY;
}

export function selectLowestVigShield(
  quotes: ReadonlyMap<ShieldKey, Quote>,
  eligibleKeys: readonly ShieldKey[] = COMBINATORIAL_SHIELDS.map((option) => option.key),
): ShieldOption | null {
  let best: ShieldOption | null = null;
  let bestVig = Number.POSITIVE_INFINITY;
  for (const option of COMBINATORIAL_SHIELDS) {
    if (!eligibleKeys.includes(option.key)) continue;
    const quote = quotes.get(option.key);
    if (!quote) continue;
    const vig = estimateShieldHouseVig(quote, option.coverage);
    if (vig < bestVig) {
      bestVig = vig;
      best = option;
    }
  }
  return best;
}

export function chooseDefaultShield(
  profile: DigitProfile,
  mode: MatchSelectionMode,
  matchCount: MatchCount,
  doubleJackpotLock: boolean,
): { shield: ShieldOption; matchDigits: number[] } {
  const options = [...COMBINATORIAL_SHIELDS].sort((a, b) => a.coverage - b.coverage || a.key.localeCompare(b.key));
  let bestOption = options[0];
  let bestDigits: number[] = [];
  let bestScore = Number.NEGATIVE_INFINITY;

  for (const option of options) {
    const candidateDigits = rankMeshDigits(
      profile,
      mode,
      doubleJackpotLock ? option.coveredDigits : undefined,
    ).slice(0, matchCount);
    if (candidateDigits.length < matchCount) continue;
    const score = candidateDigits.reduce(
      (total, digit) => total + (mode === "longest-drought" ? profile.ticksSinceLastSeen[digit] : profile.frequencies[digit]),
      0,
    );
    if (score > bestScore || (score === bestScore && option.coverage < bestOption.coverage)) {
      bestScore = score;
      bestOption = option;
      bestDigits = candidateDigits;
    }
  }

  if (bestDigits.length === 0) {
    bestDigits = rankMeshDigits(profile, mode).slice(0, matchCount);
  }
  return { shield: bestOption, matchDigits: bestDigits };
}

export function matchLegStake(
  baseStake: number,
  martingaleEnabled: boolean,
  multiplier: 1.5 | 2,
  step: number,
): number {
  const unit = Math.max(COMBINATORIAL_MIN_STAKE, Number.isFinite(baseStake) ? baseStake : COMBINATORIAL_MIN_STAKE);
  const scale = martingaleEnabled ? multiplier ** Math.max(0, Math.trunc(step)) : 1;
  return roundMoney(Math.max(COMBINATORIAL_MIN_STAKE, unit * scale));
}

export function nextMartingaleState(
  current: MartingaleState,
  netRoundPnl: number,
  enabled: boolean,
  maxSteps: number,
): MartingaleState {
  if (!enabled || netRoundPnl >= 0) return { step: 0 };
  const cap = Math.max(0, Math.trunc(maxSteps));
  return { step: Math.min(cap, Math.max(0, Math.trunc(current.step)) + 1) };
}

export function shieldLegStake(
  matchCount: MatchCount,
  matchStake: number,
  baseShieldStake: number,
  proportional: boolean,
): number {
  if (!proportional) return roundMoney(Math.max(COMBINATORIAL_MIN_STAKE, baseShieldStake));
  return Math.max(COMBINATORIAL_MIN_STAKE, roundMoney(matchCount * matchStake * 1.35));
}

export function buildCombinatorialPlan(input: {
  symbol: string;
  matchCount: MatchCount;
  matchDigits: readonly number[];
  shield: ShieldOption;
  matchStake: number;
  shieldStake: number;
  doubleJackpotLock: boolean;
}): CombinatorialPlan {
  const digits = [...new Set(input.matchDigits)].sort((a, b) => a - b);
  if (digits.length !== input.matchCount || digits.some((digit) => !Number.isInteger(digit) || digit < 0 || digit > 9)) {
    throw new Error("Match digit selection must contain the selected number of unique digits from 0 to 9.");
  }
  if (input.doubleJackpotLock && digits.some((digit) => !input.shield.coveredDigits.includes(digit))) {
    throw new Error("Double-Jackpot Overlap Lock requires every Match digit inside the Shield zone.");
  }
  const matchStake = roundMoney(Math.max(COMBINATORIAL_MIN_STAKE, input.matchStake));
  const shieldStakeValue = roundMoney(Math.max(COMBINATORIAL_MIN_STAKE, input.shieldStake));
  const legs: MeshLegPlan[] = [
    ...digits.map((digit) => ({
      role: "match" as const,
      symbol: input.symbol,
      contract: "DIGITMATCH" as const,
      barrier: String(digit),
      stake: matchStake,
      label: "MATCH " + digit,
    })),
    {
      role: "shield",
      symbol: input.symbol,
      contract: input.shield.contract,
      barrier: input.shield.barrier,
      stake: shieldStakeValue,
      label: (input.shield.contract === "DIGITOVER" ? "OVER " : "UNDER ") + input.shield.barrier + " Shield",
    },
  ];
  return {
    symbol: input.symbol,
    matchCount: input.matchCount,
    matchDigits: digits,
    shield: input.shield,
    matchStake,
    shieldStake: shieldStakeValue,
    totalOutlay: roundMoney(legs.reduce((sum, leg) => sum + leg.stake, 0)),
    legs,
  };
}

export function settleColdSymbolRound(
  ledger: SymbolColdLedger,
  symbol: string,
  netRoundPnl: number,
  enabled: boolean,
  lossLimit = 4,
  cooldownRounds = 6,
): Map<string, SymbolColdState> {
  if (!enabled) return new Map<string, SymbolColdState>();
  const next = new Map<string, SymbolColdState>();
  for (const [key, state] of ledger) {
    next.set(key, { ...state, cooldownRoundsRemaining: Math.max(0, state.cooldownRoundsRemaining - 1) });
  }
  const current = next.get(symbol) ?? { consecutiveLosses: 0, cooldownRoundsRemaining: 0 };
  if (netRoundPnl < 0) {
    const losses = current.consecutiveLosses + 1;
    next.set(
      symbol,
      losses >= lossLimit
        ? { consecutiveLosses: 0, cooldownRoundsRemaining: cooldownRounds }
        : { ...current, consecutiveLosses: losses },
    );
  } else {
    next.set(symbol, { ...current, consecutiveLosses: 0 });
  }
  return next;
}

export function coldCooldownRemaining(ledger: SymbolColdLedger, symbol: string): number {
  return ledger.get(symbol)?.cooldownRoundsRemaining ?? 0;
}

export function chooseEligibleSymbol(
  symbols: readonly string[],
  ledger: SymbolColdLedger,
  rotationEnabled: boolean,
  scores: ReadonlyMap<string, number>,
): string | null {
  const eligible = symbols.filter((symbol) => !rotationEnabled || coldCooldownRemaining(ledger, symbol) === 0);
  return [...eligible].sort((a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0) || a.localeCompare(b))[0] ?? null;
}

export function updateTrailingProfitState(
  previous: TrailingProfitState,
  sessionPnl: number,
  activationPnl = 2.5,
  givebackRatio = 0.4,
): TrailingProfitState {
  const peakPnl = Math.max(previous.peakPnl, sessionPnl);
  const armed = previous.armed || peakPnl >= activationPnl;
  const triggered = previous.triggered || (armed && peakPnl > 0 && sessionPnl <= peakPnl * (1 - givebackRatio));
  return { peakPnl, armed, triggered };
}

export function sessionCircuitBreaker(
  sessionPnl: number,
  stopLoss: number,
  takeProfit: number,
): "stop-loss" | "take-profit" | null {
  if (sessionPnl <= -Math.abs(stopLoss)) return "stop-loss";
  if (sessionPnl >= Math.abs(takeProfit)) return "take-profit";
  return null;
}

function escapeCsv(value: string | number): string {
  const text = String(value);
  return /[",\n\r]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

export interface CombinatorialAuditRow {
  timestamp: string;
  mode: string;
  symbol: string;
  activeLegs: string;
  settledDigit: number | null;
  jackpotHits: number;
  totalOutlay: number;
  netRoundPnl: number;
}

export function buildCombinatorialAuditCsv(rows: readonly CombinatorialAuditRow[]): string {
  const header = ["Timestamp", "Mesh Mode", "Symbol", "Active Mesh Legs", "Settled Digit", "Jackpot Hits", "Total Outlay", "Net Round P&L"];
  return [
    header.join(","),
    ...rows.map((row) => [
      row.timestamp,
      row.mode,
      row.symbol,
      row.activeLegs,
      row.settledDigit === null ? "-" : String(row.settledDigit),
      String(row.jackpotHits),
      row.totalOutlay.toFixed(2),
      row.netRoundPnl.toFixed(2),
    ].map(escapeCsv).join(",")),
  ].join("\n");
}
