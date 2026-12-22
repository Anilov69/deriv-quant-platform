import {
  digitMatchesTierTail,
  digitStreamQuality,
  findTrigger,
  type ParoliDirection,
  type Step1Tier,
  type ParoliTail,
} from "./paroliMath";

export type ExitStyle = "Protect" | "Bank" | "Classic";
export const cents = (v: number) => Math.round(v * 100);
export const cash = (v: number) =>
  (v < 0 ? "−" : "") + "$" + (Math.abs(v) / 100).toFixed(2);

export function parseMoney(input: string) {
  const raw = input.trim().replace(",", ".");
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(raw)) return null;
  const n = cents(Number(raw));
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

// All amounts are in cents. Profit is cumulative for this burst only.
export function nextRoll(
  net: number,
  lastGross: number,
  target: number,
  reserve: number,
  rate: number,
) {
  if (
    ![net, lastGross, target, reserve].every(Number.isSafeInteger) ||
    lastGross <= 0 ||
    reserve < 0 ||
    reserve > 100 ||
    !Number.isFinite(rate) ||
    rate <= 1
  )
    throw Error("Invalid roll inputs");
  if (net >= target) return { stake: 0, reason: "Take profit reached" };
  const room = Math.min(lastGross, net - Math.ceil((net * reserve) / 100));
  if (room < 35)
    return { stake: 0, reason: "Too little profit to roll after the reserve" };
  const needed = Math.max(35, Math.ceil((target - net) / (rate - 1) - 1e-9));
  return {
    stake: Math.min(room, needed),
    reason: needed < room ? "Reduced stake near target" : "Profit only",
  };
}

export function priceBlock(
  ask: number,
  gross: number,
  tier: Step1Tier,
  limit: number,
) {
  if (
    !Number.isSafeInteger(ask) ||
    !Number.isSafeInteger(gross) ||
    ask < 35 ||
    gross <= ask ||
    !Number.isFinite(limit)
  )
    return "Invalid contract price";
  const loss = 100 - (Number(tier) * gross) / ask;
  return loss > limit + 1e-8
    ? "Estimated cost " +
        loss.toFixed(2) +
        "% exceeds your " +
        limit +
        "% limit"
    : "";
}

export function entryBlock(
  pnl: number,
  stake: number,
  sl: number,
  tp: number,
  used: number,
  max: number,
) {
  if (
    ![pnl, stake, sl, tp, used, max].every(Number.isSafeInteger) ||
    stake < 35 ||
    sl < stake ||
    tp <= 0 ||
    max < 1
  )
    return "Check your stake and session limits.";
  if (pnl >= tp) return "Take profit reached.";
  if (sl + pnl < stake)
    return (
      "Stop loss protected. Only " +
      cash(Math.max(0, sl + pnl)) +
      " left for a " +
      cash(stake) +
      " stake."
    );
  if (used >= max) return "Burst limit reached. Reset to begin a new session.";
  return "";
}

export type StudyConfig = {
  tier: Step1Tier;
  direction: ParoliDirection;
  threshold: number;
  base: number;
  reserve: number;
  target: number;
  cost: number;
};
export type Rates = Record<ParoliTail, number>;
type Strategy = "Bank" | "Protect" | "Full roll";
export function path(
  style: Strategy,
  wins: boolean[],
  rate: number,
  c: StudyConfig,
) {
  let net = 0,
    stake = c.base;
  const trace: { stake: number; miss: number; win: number }[] = [];
  for (const won of wins.slice(0, 3)) {
    const gross = Math.round(stake * rate);
    if (priceBlock(stake, gross, c.tier, c.cost)) break;
    trace.push({ stake, miss: net - stake, win: net + gross - stake });
    net += won ? gross - stake : -stake;
    if (!won || style === "Bank" || net >= c.target) break;
    stake =
      style === "Full roll"
        ? gross
        : nextRoll(net, gross, c.target, c.reserve, rate).stake;
    if (!stake) break;
  }
  return { net, trace };
}

// The ladder continues only after a win. Sum the disjoint first-miss
// branches plus the all-wins branch, including early banking and rounding.
export function distribution(
  trace: ReturnType<typeof path>["trace"],
  tier: Step1Tier,
) {
  const p = Number(tier) / 100;
  let reach = 1,
    mean = 0,
    positive = 0;
  for (const row of trace) {
    mean += reach * (1 - p) * row.miss;
    if (row.miss > 0) positive += reach * (1 - p);
    reach *= p;
  }
  const best = trace.at(-1)?.win ?? 0;
  return {
    mean: mean + reach * best,
    positive: positive + (best > 0 ? reach : 0),
    sweep: trace.length ? reach : 0,
  };
}

export function interval(wins: number, n: number) {
  if (!n) return [0, 1];
  const z = 1.96,
    p = wins / n,
    mid = p + (z * z) / (2 * n),
    width = z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n),
    scale = 1 + (z * z) / n;
  return [
    Math.max(0, (mid - width) / scale),
    Math.min(1, (mid + width) / scale),
  ];
}

function summary() {
  return { net: 0, peak: 0, draw: 0, positive: 0 };
}
function bucket() {
  return {
    count: 0,
    hits: 0,
    blocked: 0,
    bySide: { over: { hits: 0, n: 0 }, under: { hits: 0, n: 0 } },
    strategies: { Bank: summary(), Protect: summary(), "Full roll": summary() },
  };
}
// One feed, chronological halves. Identical entries and three subsequent ticks
// reserved for every policy, even if its first order loses. No overlapping payoffs.
export function replaySniper(digits: number[], rates: Rates, c: StudyConfig) {
  if (
    digits.length < 120 ||
    digits.some((d) => !Number.isInteger(d) || d < 0 || d > 9)
  )
    throw Error("Need at least 120 valid ticks.");
  const split = Math.floor(digits.length / 2),
    early = bucket(),
    late = bucket();
  let high = 0,
    low = 0,
    free = 60;
  for (let i = 0; i < digits.length - 3; i++) {
    high = digitMatchesTierTail(digits[i], c.tier, "over") ? 0 : high + 1;
    low = digitMatchesTierTail(digits[i], c.tier, "under") ? 0 : low + 1;
    if (
      i + 1 < free ||
      Math.max(high, low) < c.threshold ||
      (i + 1 < split && i + 3 >= split)
    )
      continue;
    const signal = findTrigger(
      [
        {
          symbol: "replay",
          order: 0,
          high,
          low,
          enabled: true,
          ready: true,
          overAvailable: true,
          underAvailable: true,
          ...digitStreamQuality(digits.slice(i - 59, i + 1)),
        },
      ],
      c.threshold,
      c.direction,
    );
    if (!signal) continue;
    const part = i + 1 < split ? early : late;
    const tail = signal.tail,
      rate = rates[tail];
    if (priceBlock(c.base, Math.round(c.base * rate), c.tier, c.cost)) {
      part.blocked++;
      continue;
    }
    free = i + 4;
    const wins = digits
      .slice(i + 1, i + 4)
      .map((d) => digitMatchesTierTail(d, c.tier, tail));
    part.count++;
    part.hits += Number(wins[0]);
    part.bySide[tail].hits += Number(wins[0]);
    part.bySide[tail].n++;
    for (const key of ["Bank", "Protect", "Full roll"] as const) {
      const row = part.strategies[key],
        delta = path(key, wins, rate, c).net;
      row.net += delta;
      row.positive += Number(delta > 0);
      row.peak = Math.max(row.peak, row.net);
      row.draw = Math.max(row.draw, row.peak - row.net);
    }
  }
  return { early, late };
}

export function sampleDigits(count = 5000) {
  let x = 73517;
  return Array.from({ length: count }, () => {
    x = (Math.imul(1664525, x) + 1013904223) >>> 0;
    return Math.floor((x / 4294967296) * 10);
  });
}
