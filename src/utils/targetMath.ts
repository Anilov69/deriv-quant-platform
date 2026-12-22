import type { QuoteRequest, Quote } from "@/deriv";
export interface Config {
  unit: number;
  risk: number;
  goal: number;
  turns: number;
  budget: number;
}
export const initial: Config = {
  unit: 35,
  risk: 70,
  goal: 140,
  turns: 8,
  budget: 10,
};
export function readLimits(
  stake: string,
  sl: string,
  tp: string,
  turns: number,
  budget: number,
): Config | string {
  const values = [stake, sl, tp].map((v) => v.trim().replace(",", "."));
  if (values.some((v) => !/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(v)))
    return "Enter all three USD amounts with up to two decimal places.";
  const [unit, risk, goal] = values.map((v) => Math.round(Number(v) * 100));
  if (unit < 35) return "Base stake must be at least $0.35.";
  if (risk < unit) return "Stop loss must cover at least one base stake.";
  if (goal < 1) return "Take profit must be at least $0.01.";
  if (risk + goal > 6000)
    return "Stop loss and take profit together must be $60 or less for this planner.";
  if (
    !Number.isInteger(turns) ||
    turns < 1 ||
    turns > 20 ||
    !Number.isInteger(budget) ||
    budget < 0 ||
    budget > 100
  )
    return "Check the advanced limits.";
  return { unit, risk, goal, turns, budget };
}
export interface Ticket {
  code: string;
  cost: number;
  gross: number;
  hits: number;
}
export const codes = [
  "M0",
  "U2",
  "O7",
  "U3",
  "O6",
  "U4",
  "O5",
  "U5",
  "O4",
  "U6",
  "O3",
  "U7",
  "O2",
  "U8",
  "O1",
  "U9",
  "O0",
];
export function covers(code: string, d: number) {
  const k = Number(code[1]);
  return code[0] === "M" ? d === k : code[0] === "U" ? d < k : d > k;
}
export function quoteInput(
  code: string,
  symbol: string,
  cost: number,
): QuoteRequest {
  if (!codes.includes(code)) throw Error("Unknown ticket");
  return {
    symbol,
    stake: cost / 100,
    contract:
      code[0] === "M"
        ? "DIGITMATCH"
        : code[0] === "U"
          ? "DIGITUNDER"
          : "DIGITOVER",
    duration: 1,
    durationUnit: "t",
    currency: "USD",
    barrier: code[1],
  };
}
export function cents(x: number) {
  const n = Math.round(100 * x);
  if (!Number.isSafeInteger(n) || Math.abs(n - 100 * x) > 0.00001)
    throw Error("USD precision mismatch");
  return n;
}
export function ticket(code: string, cost: number, q: Quote): Ticket {
  const gross = cents(q.payout);
  if (
    !codes.includes(code) ||
    cost <= 0 ||
    !q.id ||
    cents(q.ask) !== cost ||
    gross <= cost ||
    gross > 100 * cost
  )
    throw Error("Invalid quote for " + code);
  return {
    cost,
    gross,
    code,
    hits: Array.from({ length: 10 }, (_, i) => i).filter((d) => covers(code, d))
      .length,
  };
}
// Illustrative, intentionally lossy table. No historical execution claims.
export function example(unit: number) {
  return [unit, 2 * unit].flatMap((cost) =>
    codes.map((code) => {
      const rate =
        code === "M0"
          ? 8.94
          : ((code[0] === "U" ? 0.95 : 0.94) * 10) /
            (code[0] === "U" ? Number(code[1]) : 9 - Number(code[1]));
      return ticket(code, cost, {
        id: "sample",
        ask: cost / 100,
        payout: Math.floor(cost * rate) / 100,
      });
    }),
  );
}
export interface NodeResult {
  chance: number;
  mean: number;
  spent: number;
  excess: number;
  residual: number;
  count: number;
  pick?: Ticket;
}
export const edge = (a: Ticket) => (a.hits * a.gross) / (10 * a.cost) - 1;
export function planner(c: Config, book: Ticket[], penalty = 0) {
  if (
    ![c.unit, c.goal, c.risk, c.turns, c.budget].every(Number.isSafeInteger) ||
    c.unit < 35 ||
    c.risk < c.unit ||
    c.goal < 1 ||
    c.turns < 1 ||
    c.turns > 20 ||
    c.goal + c.risk > 6000 ||
    c.budget < 0 ||
    c.budget > 100
  )
    throw Error("Invalid sprint limits");
  const memo = new Map<number, NodeResult>();
  const actions = book.filter(
    (t) => (t.cost === c.unit || t.cost === 2 * c.unit) && edge(t) <= 1e-10,
  );
  function solve(x: number, n: number): NodeResult {
    const won = x >= c.goal;
    let best: NodeResult = {
      chance: won ? 1 : 0,
      mean: x,
      spent: 0,
      excess: won ? x - c.goal : 0,
      residual: won ? 0 : x + c.risk,
      count: 0,
    };
    if (won || n <= 0 || x + c.risk < c.unit) return best;
    const key = n * 10000 + x + c.risk;
    const old = memo.get(key);
    if (old) return old;
    let score = 0;
    for (const a of actions) {
      if (a.cost > c.unit && x < a.cost) continue;
      const w = solve(x + a.gross - a.cost, n - 1),
        l = solve(x - a.cost, n - 1);
      const p = a.hits / 10,
        q = 1 - p;
      const chance = p * w.chance + q * l.chance;
      const mean = p * w.mean + q * l.mean;
      const value = chance + (penalty * (mean - x)) / c.risk;
      if (
        chance === 0 ||
        value < score - 1e-12 ||
        (Math.abs(value - score) < 1e-12 && mean <= best.mean + 1e-10)
      )
        continue;
      best = {
        chance,
        mean,
        spent: a.cost + p * w.spent + q * l.spent,
        count: 1 + p * w.count + q * l.count,
        excess: p * w.excess + q * l.excess,
        residual: p * w.residual + q * l.residual,
        pick: a,
      };
      score = value;
    }
    memo.set(key, best);
    return best;
  }
  return solve;
}
// Select a feasible policy on an explicit penalty grid. No interpolation between policies.
export function research(c: Config, book: Ticket[]) {
  const unrestricted = planner(c, book);
  const loose = unrestricted(0, c.turns);
  const fixed = book
    .filter((t) => t.cost === c.unit && edge(t) <= 1e-10)
    .map((t) => ({ t, result: planner(c, [t])(0, c.turns) }))
    .sort(
      (a, b) =>
        b.result.chance - a.result.chance || b.result.mean - a.result.mean,
    );
  const allowed = (s: NodeResult) =>
    s.mean >= (-c.risk * c.budget) / 100 - 1e-8;
  let policy = planner(c, [], 0),
    root = policy(0, c.turns),
    weight = 0;
  for (const k of [0, 0.1, 0.25, 0.5, 1, 2, 3, 4, 6, 8, 12, 20]) {
    const f = k === 0 ? unrestricted : planner(c, book, k),
      s = f(0, c.turns);
    if (allowed(s)) {
      policy = f;
      root = s;
      weight = k;
      break;
    }
  }
  const baseline = fixed.find((v) => allowed(v.result));
  if (baseline && baseline.result.chance > root.chance + 1e-10) {
    policy = planner(c, [baseline.t]);
    root = baseline.result;
    weight = -1;
  }
  function noTrade(net: number, left: number) {
    if (!unrestricted(net, left).pick)
      return "Take profit is out of reach with the remaining trades and eligible quotes.";
    if (weight === -1)
      return "The fixed contract cannot reach take profit in the remaining trades.";
    return "Cost filter stopped trading. The remaining paths cost too much under the selected average loss limit.";
  }
  return { root, policy, weight, loose, baseline, fixed: fixed[0], noTrade };
}
export interface Row {
  time: string;
  code: string;
  ask: number;
  gross: number;
  net: number;
  id: string;
  source: string;
  symbol: string;
  latency: number;
}
export function stats(values: number[]) {
  let peak = 0,
    net = 0,
    draw = 0,
    plus = 0,
    minus = 0,
    wins = 0;
  for (const v of values) {
    net += v;
    peak = Math.max(net, peak);
    draw = Math.max(draw, peak - net);
    if (v > 0) {
      plus += v;
      wins++;
    } else minus -= v;
  }
  return { n: values.length, net, draw, plus, minus, wins };
}
export function replay(
  c: Config,
  plan: ReturnType<typeof planner>,
  digits: number[],
) {
  let net = 0,
    n = 0;
  const gains: number[] = [];
  for (const d of digits) {
    const a = plan(net, c.turns - n).pick;
    if (!a) break;
    const v = (covers(a.code, d) ? a.gross : 0) - a.cost;
    net += v;
    n++;
    gains.push(v);
  }
  return { net, n, gains, hit: net >= c.goal };
}
export function audit(csv: string) {
  const lines = csv
    .replace(/^\uFEFF/, "")
    .trim()
    .split(/\r?\n/);
  const split = (s: string) =>
    s
      .split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)
      .map((t) => t.trim().replace(/^"|"$/g, ""));
  const head = split(lines.shift() || "");
  const names: Record<string, string> = {
    "Net Burst P&L": "Paroli Sniper",
    "Net P&L": "Quant Desk",
    "Net Round P&L": "Combinatorial Mesh",
    "Net Ticket P&L": "Target Run",
  };
  const i = head.findIndex((h) => Object.hasOwn(names, h)),
    date = head.indexOf("Timestamp");
  if (i < 0 || date < 0 || !lines.length)
    throw Error("Choose a strategy audit CSV with dated net results.");
  const rows = lines
    .map((line) => {
      const fields = split(line),
        time = Date.parse(fields[date]);
      if (
        fields.length !== head.length ||
        !Number.isFinite(time) ||
        !/^[-+]?\d+(\.\d{1,2})?$/.test(fields[i])
      )
        throw Error("Invalid CSV row. No data imported.");
      return { time, v: cents(Number(fields[i])) };
    })
    .sort((a, b) => a.time - b.time);
  return { name: names[head[i]], ...stats(rows.map((r) => r.v)) };
}
