import type { Tick, Quote } from "@/deriv";
import type { QuantTradePlan } from "./quantEngineMath";
import { QUANT_BUFFER_SIZE } from "./quantEngineMath";

export const MIN_WINDOWS = 40;
export const QUOTE_LIFE = 12_000;
export const c = (v: number) => Math.round(v * 100);
export const money = (v: number) =>
  (v < 0 ? "−" : "") + "$" + Math.abs(v).toFixed(2);
export const pc = (v: number) => (v * 100).toFixed(1) + "%";
export function amount(s: string) {
  const n = s.trim().replace(",", ".");
  if (
    !/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(n) ||
    !Number.isSafeInteger(c(Number(n)))
  )
    return 0;
  return Number(n);
}
export function lossCheck(
  pnl: number,
  stake: number,
  sl: number,
  tp: number,
  count: number,
  max: number,
) {
  if (
    ![pnl, stake, sl, tp, max, count].every(Number.isFinite) ||
    stake < 0.35 ||
    stake > 1.5 ||
    sl < stake ||
    tp < 0.01 ||
    max < 1
  )
    return "Check your session limits.";
  if (c(pnl) >= c(tp)) return "Take profit reached.";
  if (c(pnl) <= -c(sl)) return "Stop loss reached.";
  if (count >= max) return "Trade limit reached · " + count + " settled.";
  if (c(pnl) + c(sl) < c(stake))
    return (
      "Stop loss protected · " +
      money((c(pnl) + c(sl)) / 100) +
      " left, below " +
      money(stake) +
      "."
    );
  return "";
}

export type Terms = Pick<
  QuantTradePlan,
  "contract" | "barrier" | "barrier2" | "unit" | "duration"
>;
const dual = new Set(["UPORDOWN", "RANGE", "EXPIRYRANGE", "EXPIRYMISS"]);
export function checkTerms(t: Terms) {
  if (
    !Number.isSafeInteger(t.duration) ||
    t.duration <= 0 ||
    !["t", "s", "m"].includes(t.unit)
  )
    return false;
  const valid = (s: string | null | undefined) =>
    !!s &&
    /^[+-]\d+(?:\.\d+)?$/.test(s) &&
    Number.isFinite(Number(s)) &&
    Number(s) !== 0;
  if (dual.has(t.contract))
    return (
      valid(t.barrier) &&
      valid(t.barrier2) &&
      Number(t.barrier) > 0 &&
      Number(t.barrier2) < 0
    );
  if (t.barrier2) return false;
  if (t.contract === "NOTOUCH" || t.contract === "ONETOUCH")
    return valid(t.barrier);
  return (
    (t.contract === "CALL" || t.contract === "PUT") &&
    (t.barrier === null || valid(t.barrier))
  );
}

export function pays(t: Terms, move: number, low: number, high: number) {
  // Compare in price units, preserving equality at tick boundaries.
  const top = Number(t.barrier),
    bottom = Number(t.barrier2);
  const hit = top > 0 ? high >= top : low <= top;
  const outside = high >= top || low <= bottom;
  switch (t.contract) {
    case "CALL":
      return move > top;
    case "PUT":
      return move < top;
    case "ONETOUCH":
      return hit;
    case "NOTOUCH":
      return !hit;
    case "RANGE":
      return !outside;
    case "UPORDOWN":
      return outside;
    case "EXPIRYRANGE":
      return move > bottom && move < top;
    case "EXPIRYMISS":
      return move < bottom || move > top;
    default:
      throw Error("Unsupported payoff");
  }
}
function delta(q: number, s: number) {
  return Number((q - s).toFixed(9));
}
type Window = {
  epoch: number;
  start: number;
  last: number;
  low: number;
  high: number;
  ticks: number;
};
function advance(w: Window, t: Terms, q: Tick) {
  w.ticks++;
  w.last = q.epoch;
  const end = delta(q.quote, w.start);
  w.high = Math.max(end, w.high);
  w.low = Math.min(end, w.low);
  const expired =
    t.unit === "t"
      ? w.ticks >= t.duration
      : q.epoch - w.epoch >= t.duration * (t.unit === "m" ? 60 : 1);
  return expired ? pays(t, end, w.low, w.high) : null;
}
function begin(t: Tick): Window {
  return {
    start: t.quote,
    epoch: t.epoch,
    last: t.epoch,
    low: 0,
    high: 0,
    ticks: 0,
  };
}
function validTick(t: Tick) {
  return (
    Number.isFinite(t.quote) &&
    t.quote > 0 &&
    Number.isSafeInteger(t.epoch) &&
    t.epoch > 0
  );
}
function cadence(ticks: readonly Tick[]) {
  const gaps = new Map<number, number>();
  let step = 1,
    max = 0;
  for (let i = 1; i < ticks.length; i++) {
    const diff = ticks[i].epoch - ticks[i - 1].epoch;
    if (diff < 1 || diff > 5) continue;
    const n = (gaps.get(diff) ?? 0) + 1;
    gaps.set(diff, n);
    if (n > max) {
      step = diff;
      max = n;
    }
  }
  return step;
}
export function lowerBound(wins: number, n: number) {
  if (!n || wins === 0) return 0;
  const p = wins / n,
    z = 1.96;
  return Math.max(
    0,
    (p +
      (z * z) / (2 * n) -
      z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) /
      (1 + (z * z) / n),
  );
}
export function evidence(t: Terms, ticks: readonly Tick[]) {
  // Hold out the most recent 150 ticks used by the live signal.
  const prior = ticks.slice(0, -QUANT_BUFFER_SIZE);
  let n = 0,
    wins = 0,
    window: Window | null = null;
  const step = cadence(prior);
  if (checkTerms(t)) {
    for (const q of prior) {
      if (!validTick(q)) {
        window = null;
        continue;
      }
      if (!window || q.epoch - window.last !== step) {
        window = begin(q);
        continue;
      }
      const win = advance(window, t, q);
      if (win === null) continue;
      n++;
      wins += Number(win);
      window = null;
    }
  }
  return { n, wins, step, low: lowerBound(wins, n) };
}
export type Evidence = ReturnType<typeof evidence>;
export function quoteBatch<T>(items: readonly T[], cursor: number) {
  const count = Math.min(2, items.length);
  const batch = Array.from(
    { length: count },
    (_, i) => items[(cursor + i) % items.length],
  );
  return { batch, next: items.length ? (cursor + count) % items.length : 0 };
}

export function requiredProbability(
  quote: Pick<Quote, "ask" | "payout">,
  minEv: number,
) {
  return (quote.ask / quote.payout) * (1 + minEv / 100);
}
export function betterQuote<
  T extends { evPct: number; evPerSec: number; evidence: Evidence },
>(a: T, b: T, min: number) {
  const enoughA = a.evidence.n >= MIN_WINDOWS,
    enoughB = b.evidence.n >= MIN_WINDOWS;
  if (enoughA !== enoughB) return enoughA;
  if (a.evPct >= min && b.evPct >= min) return a.evPerSec > b.evPerSec;
  return a.evPct > b.evPct;
}

export function scanStats() {
  return {
    attempts: 0,
    changed: 0,
    errors: 0,
    thin: 0,
    below: 0,
    capped: 0,
    passed: 0,
    refused: 0,
    best: null as number | null,
    lastError: "",
  };
}
export type ScanStats = ReturnType<typeof scanStats>;
export function recordPrice(
  stats: ScanStats,
  windows: number,
  ev: number,
  modelEv: number,
  min: number,
) {
  if (windows < MIN_WINDOWS) {
    stats.thin++;
    return;
  }
  stats.best = stats.best === null ? ev : Math.max(stats.best, ev);
  if (ev >= min) stats.passed++;
  else if (modelEv >= min) stats.capped++;
  else stats.below++;
}

export type EntryRule = "strict" | "demoModel";
export type OrderOrigin = "manual" | "auto" | "demoTest";

// Unknown, changed and real accounts never opt into a demo rule.
export function entryRule(kind: string, demoModel: boolean): EntryRule {
  return kind === "demo" && demoModel ? "demoModel" : "strict";
}

export function eligiblePrice(
  quote: { rule: EntryRule; evPct: number; evidence: Evidence },
  min: number,
  kind: string,
  selected: EntryRule,
  origin: OrderOrigin,
  armed: boolean,
  approved: boolean,
) {
  if (kind !== "demo" && kind !== "real") return false;
  if (
    quote.rule !== selected ||
    selected !== entryRule(kind, selected === "demoModel")
  )
    return false;
  if (
    !Number.isFinite(quote.evPct) ||
    !Number.isFinite(min) ||
    min < 2 ||
    quote.evidence.n < MIN_WINDOWS
  )
    return false;
  if (origin === "demoTest") return kind === "demo" && !armed && approved;
  if (origin === "auto" ? !armed : armed) return false;
  if (kind === "real" && origin === "manual" && !approved) return false;
  return quote.evPct >= min;
}

export function assess(
  plan: QuantTradePlan,
  quote: Quote,
  e: Evidence,
  stress: number,
  rule: EntryRule = "strict",
) {
  const { ask, payout } = quote;
  if (
    !checkTerms(plan) ||
    !quote.id ||
    !Number.isFinite(ask) ||
    ask <= 0 ||
    !Number.isFinite(payout) ||
    payout <= ask ||
    !Number.isFinite(plan.pRealized) ||
    plan.pRealized < 0 ||
    plan.pRealized > 1 ||
    !Number.isFinite(stress) ||
    stress < 0
  )
    throw Error("Unusable price or unsupported payoff.");
  const enough = e.n >= MIN_WINDOWS;
  const modelP = Math.max(0, plan.pRealized - stress / 100);
  const strictP = Math.max(0, Math.min(plan.pRealized, e.low) - stress / 100);
  const p = enough ? (rule === "demoModel" ? modelP : strictP) : 0;
  const ev = ((p * payout) / ask - 1) * 100;
  return {
    p,
    ev,
    strictP: enough ? strictP : 0,
    strictEv: enough ? ((strictP * payout) / ask - 1) * 100 : -100,
    modelEv: ((modelP * payout) / ask - 1) * 100,
    raw: ((plan.pRealized * payout) / ask - 1) * 100,
    breakEven: ask / payout,
  };
}

export type Trial = {
  plan: QuantTradePlan;
  quote: Quote;
  ev: number;
  raw: number;
  p: number;
  gate: number;
  step: number;
  last: number;
  signalTime: number;
  window?: Window;
};
export type Result = {
  symbol: string;
  contract: string;
  at: number;
  entry: number;
  end: number;
  term: string;
  barrier: string;
  gate: number;
  ask: number;
  payout: number;
  win: boolean;
  net: number;
  passed: boolean;
  raw: number;
  ev: number;
  model: number;
  p: number;
};
export function follow(trial: Trial, q: Tick): Result | "gap" | null {
  if (!validTick(q) || q.epoch - trial.last !== trial.step) return "gap";
  trial.last = q.epoch;
  if (!trial.window) {
    trial.window = begin(q);
    return null;
  }
  const a = trial.plan,
    win = advance(trial.window, a, q);
  if (win === null) return null;
  const { ask, payout } = trial.quote;
  return {
    symbol: a.symbol,
    contract: a.contract,
    at: trial.signalTime,
    entry: trial.window.epoch,
    end: q.epoch,
    term: a.duration + a.unit,
    barrier: [a.barrier, a.barrier2].filter(Boolean).join(" / "),
    gate: trial.gate,
    ask,
    payout,
    win,
    net: win ? payout - ask : -ask,
    passed: trial.ev >= trial.gate,
    raw: trial.raw,
    ev: trial.ev,
    model: a.pRealized,
    p: trial.p,
  };
}
export function score(rows: Result[]) {
  let wins = 0,
    cost = 0,
    net = 0,
    raw = 0,
    guarded = 0;
  for (const r of rows) {
    wins += Number(r.win);
    cost += r.ask;
    net += r.net;
    raw += (r.model - Number(r.win)) ** 2;
    guarded += (r.p - Number(r.win)) ** 2;
  }
  return {
    n: rows.length,
    wins,
    net,
    cost,
    raw: raw / Math.max(1, rows.length),
    guarded: guarded / Math.max(1, rows.length),
  };
}
