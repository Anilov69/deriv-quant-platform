import type { DerivSession, QuoteRequest, Quote, Tick } from "@/deriv";
import { catalog, finalProfit } from "@/utils/certificate";
import {
  type Config,
  type Ticket,
  type Row,
  type NodeResult,
  quoteInput,
  codes,
  ticket,
  cents,
  replay,
} from "./targetMath";

type Desk = Pick<
  DerivSession,
  "accountId" | "live" | "quote" | "buy" | "contractSnapshot"
>;
export const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export type Source = {
  quote: (input: QuoteRequest) => Promise<Quote>;
  history: (symbol: string, count: number) => Promise<Tick[]>;
};
export function publicSource() {
  const socket = new WebSocket(
    "wss://api.derivws.com/trading/v1/options/ws/public",
  );
  const ready = new Promise<void>((ok, no) => {
    const timer = setTimeout(
      () => no(Error("Public connection timed out")),
      10000,
    );
    socket.onopen = () => {
      clearTimeout(timer);
      ok();
    };
    socket.onerror = () => {
      clearTimeout(timer);
      no(Error("Public connection failed"));
    };
  });
  let serial = 0;
  async function call(body: Record<string, unknown>) {
    await ready;
    const req_id = ++serial;
    return new Promise<Record<string, unknown>>((ok, no) => {
      const timer = setTimeout(
        () => no(Error("Public request timed out")),
        10000,
      );
      socket.onmessage = (e) => {
        try {
          const msg = JSON.parse(e.data);
          if (msg.req_id !== req_id) return;
          clearTimeout(timer);
          if (msg.error) no(Error(msg.error.message));
          else ok(msg);
        } catch {
          no(Error("Invalid data from public endpoint"));
        }
      };
      socket.send(JSON.stringify({ ...body, req_id }));
    });
  }
  return {
    close: () => socket.close(),
    async quote(q: QuoteRequest) {
      const v = (
        await call({
          proposal: 1,
          amount: q.stake,
          basis: "stake",
          currency: "USD",
          underlying_symbol: q.symbol,
          duration: 1,
          duration_unit: "t",
          contract_type: q.contract,
          barrier: q.barrier,
        })
      ).proposal as Record<string, unknown>;
      return {
        ask: Number(v.ask_price),
        payout: Number(v.payout),
        id: String(v.id || ""),
      };
    },
    async history(symbol: string, count: number) {
      const h = (
        await call({
          ticks_history: symbol,
          count,
          end: "latest",
          style: "ticks",
        })
      ).history as { prices: number[]; times: number[] };
      return h.prices.map((p, i) => ({
        quote: Number(p),
        epoch: Number(h.times[i]),
      }));
    },
  };
}
export async function scan(
  source: Source,
  symbol: string,
  unit: number,
  progress: (i: number) => void,
  active: () => boolean,
  boost = true,
) {
  const rows: Ticket[] = [];
  for (const cost of boost ? [unit, unit * 2] : [unit])
    for (const code of codes) {
      if (!active()) throw Error("Scan stopped");
      progress(rows.length + 1);
      if (!catalog.includes(code)) throw Error("Unknown code");
      const q = await source.quote(quoteInput(code, symbol, cost));
      rows.push(ticket(code, cost, q));
      await wait(360);
    }
  if (!active()) throw Error("Scan stopped");
  return rows;
}
export function sample(seed = 1616) {
  let s = seed;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return Math.floor((10 * s) / 4294967296);
  };
}
export function summarize(
  c: Config,
  plan: (x: number, n: number) => NodeResult,
  digits: number[],
) {
  let hits = 0,
    count = 0,
    sum = 0,
    loss = 0,
    worst = 0,
    draw = 0,
    gain = 0,
    tickets = 0,
    log = 0;
  for (let i = 0; i + c.turns <= digits.length; i += c.turns) {
    const r = replay(c, plan, digits.slice(i, i + c.turns));
    count++;
    sum += r.net;
    hits += Number(r.hit);
    tickets += r.n;
    let peak = 0,
      x = 0;
    for (const g of r.gains) {
      x += g;
      peak = Math.max(peak, x);
      draw = Math.max(draw, peak - x);
      if (g > 0) gain += g;
      else loss -= g;
    }
    worst = Math.min(worst, r.net);
    log += Math.log1p(r.net / (10 * c.risk));
  }
  if (!count) throw Error("No complete windows");
  return {
    count,
    hits,
    tickets,
    sum,
    worst,
    draw,
    loss,
    gain,
    log: log / count,
  };
}

export interface Guard {
  kind: string;
  id: string;
  balance: number | null;
  usd: boolean;
}
export interface RoundIO {
  desk: Desk;
  // Scoped to a single confirmed invocation, never stored across runs.
  realApproval?: { accountId: string; maxStake: number; single: boolean };
  guard: () => Guard;
  active: () => boolean;
  report: (text: string) => void;
  append: (r: Row) => void;
  pending: (value: string | null) => void;
  sleep: (ms: number) => Promise<void>;
  noTrade?: (net: number, left: number) => string;
}
export function sessionStop(c: Config, x: number, n: number) {
  const dollars = (v: number) => "$" + (v / 100).toFixed(2);
  if (x >= c.goal)
    return (
      "Take profit reached · +" +
      dollars(x) +
      " (target " +
      dollars(c.goal) +
      ")."
    );
  if (x <= -c.risk)
    return "Stop loss reached · −" + dollars(-x) + ". Loss budget used.";
  if (x + c.risk < c.unit)
    return (
      "Stop loss protected · " +
      dollars(x + c.risk) +
      " left, below your " +
      dollars(c.unit) +
      " stake."
    );
  if (n >= c.turns)
    return "Trade limit reached · " + n + " of " + c.turns + " settled.";
  return "";
}
export async function execute(
  c: Config,
  symbol: string,
  plan: (x: number, n: number) => NodeResult,
  io: RoundIO,
  previous: readonly Row[] = [],
  single = false,
) {
  const { desk, guard, report, append, pending, sleep } = io;
  const account = guard().id;
  const approval = io.realApproval;
  const kind = approval ? "real" : "demo";
  if (
    approval &&
    (approval.accountId !== account ||
      approval.single !== single ||
      ![c.unit, 2 * c.unit].includes(approval.maxStake))
  )
    throw Error("Real order confirmation does not match this session.");
  let x = previous.reduce((v, r) => v + r.net, 0);
  const reason = sessionStop(c, x, previous.length);
  if (reason) return reason;
  function check(required: number) {
    const a = guard();
    if (!io.active()) throw Error("Stopped before the next order.");
    if (
      !account ||
      account !== a.id ||
      !desk.live ||
      desk.accountId !== account ||
      a.kind !== kind ||
      !a.usd ||
      a.balance === null ||
      !Number.isFinite(a.balance) ||
      a.balance * 100 + 1e-7 < required
    )
      throw Error(
        "Check your selected " + kind + " USD account, connection and balance.",
      );
  }
  check(c.risk + x);
  for (let i = previous.length; i < c.turns; i++) {
    if (!io.active()) return "Stopped after settlement";
    const a = plan(x, c.turns - i).pick;
    if (!a)
      return (
        io.noTrade?.(x, c.turns - i) ??
        "No eligible trade for the remaining target and cost limit."
      );
    if (
      (approval && a.cost > approval.maxStake) ||
      x - a.cost < -c.risk ||
      (a.cost > c.unit && x < a.cost)
    )
      throw Error("Exposure limit reached");
    check(a.cost);
    report("Checking " + a.code + " · ticket " + (i + 1));
    const start = Date.now();
    const q = await desk.quote(quoteInput(a.code, symbol, a.cost));
    const latency = Date.now() - start;
    if (latency > 3000 || ticket(a.code, a.cost, q).gross !== a.gross)
      throw Error("Quote changed or stale. Scan again.");
    check(a.cost);
    const time = new Date().toISOString();
    const label =
      time +
      " · " +
      symbol +
      " " +
      a.code +
      " · USD " +
      (a.cost / 100).toFixed(2);
    pending(label + " · purchase unconfirmed");
    report("Submitting one " + kind + " order");
    const id = await desk.buy(q.id, q.ask);
    if (!Number.isSafeInteger(id) || id <= 0)
      throw Error("Unconfirmed contract ID");
    pending(label + " · contract " + id);
    report("Settling #" + id);
    let profit = null;
    for (let poll = 0; poll < 14; poll++) {
      await sleep(1500);
      if (!desk.live || desk.accountId !== account) break;
      profit = finalProfit(await desk.contractSnapshot(id), id);
      if (profit !== null) break;
    }
    if (profit === null)
      throw Error("No final report. Verify your Deriv statement.");
    const net = cents(profit);
    append({
      time,
      code: a.code,
      ask: a.cost,
      gross: a.gross,
      net,
      id: String(id),
      source: approval ? "Real" : "Demo",
      symbol,
      latency,
    });
    pending(null);
    x += net;
    if (net !== -a.cost && net !== a.gross - a.cost)
      return "Settlement differs from model. Session ended.";
    const end = sessionStop(c, x, i + 1);
    if (end) return end;
    if (!io.active()) return "Paused after settlement. Session totals saved.";
    if (single)
      return "One trade settled. Continue manually or start Auto Trade.";
  }
  return "Ticket limit reached";
}
