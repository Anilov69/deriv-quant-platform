import type { DerivSession, Account } from "@/deriv";
import { proposal, evaluate } from "./genesis";
import { finalProfit } from "./certificate";
import { cents } from "./targetMath";

export const sizes = [
  [60, 35],
  [66, 38],
] as const;
export const codes = ["U3", "O8"] as const;
export function model(mode: number) {
  return evaluate(
    sizes[mode].map((cost, i) => ({
      code: codes[i],
      cost,
      gross: Math.floor((cost * 950) / (i ? 100 : 300)),
    })),
  );
}
type Desk = Pick<
  DerivSession,
  "accountId" | "live" | "quoteBundle" | "buy" | "contractSnapshot"
>;
export async function price(d: Desk, symbol: string, mode: number) {
  const a = sizes[mode];
  if (!a || !symbol || !d.live) throw Error("Connect to a digit market.");
  const start = Date.now();
  const q = await d.quoteBundle(
    a.map((cost, i) => proposal(codes[i], symbol, cost)),
  );
  if (Date.now() - start > 3000 || q.length !== 2 || q[0].id === q[1].id)
    throw Error("Stale or incomplete quotes. Check prices again.");
  const basket = evaluate(
    q.map(({ id, ask, payout }, i) => {
      const cost = cents(ask),
        gross = cents(payout);
      if (!id || cost !== a[i] || gross <= cost || gross > cost * 12)
        throw Error("Invalid quote. Check the stake and payout.");
      return { code: codes[i], cost, gross };
    }),
  );
  return { basket, q };
}
export type Config = {
  mode: number;
  symbol: string;
  account: string;
  kind: Account["kind"];
  sl: number;
  tp: number;
  rounds: number;
};
export type Leg = { id?: number; net?: number; epoch?: number; spot?: number };
export type Row = {
  time: string;
  symbol: string;
  mode: number;
  legs: Leg[];
  net: number | null;
  timing: string;
  mean: number;
};
export type IO = {
  priced?: (basket: ReturnType<typeof model>) => void;
  desk: Desk;
  guard: () => { account?: Account; balance: number | null; currency: string };
  active: () => boolean;
  approve: (text: string) => boolean;
  save: (text: string | null) => void;
  report: (text: string) => void;
  append: (r: Row) => void;
  sleep: (ms: number) => Promise<void>;
};
export const cash = (n: number, precision = 2) =>
  (n < 0 ? "−" : "") + "$" + (Math.abs(n) / 100).toFixed(precision);
function timing([a, b]: Leg[]) {
  if (!a.epoch || !b.epoch) return "Exit timing unknown";
  if (a.epoch !== b.epoch) return "Different exit times";
  if (a.spot === undefined || b.spot === undefined)
    return "Same time · spot unknown";
  return a.spot === b.spot ? "Matching exits" : "Different exit prices";
}
export async function run(c: Config, io: IO) {
  const { account, kind, mode, symbol, sl, tp, rounds } = c;
  const { desk, report, save } = io;
  if (
    !account ||
    !symbol ||
    !sizes[mode] ||
    !["demo", "real"].includes(kind) ||
    ![sl, tp, rounds].every(Number.isSafeInteger) ||
    tp < 1 ||
    rounds < 1 ||
    rounds > 20
  )
    throw Error("Check limits and account.");
  const cost = model(mode).cost;
  if (sl < cost) throw Error("Stop loss must cover one round.");
  function connected() {
    const a = io.guard();
    return (
      desk.live &&
      desk.accountId === account &&
      a.account?.id === account &&
      a.account.kind === kind &&
      a.account.currency === "USD" &&
      a.currency === "USD"
    );
  }
  function check() {
    const { balance } = io.guard();
    if (!io.active()) throw Error("Stopped before buying.");
    if (
      !connected() ||
      balance === null ||
      !Number.isFinite(balance) ||
      balance * 100 + 1e-6 < cost
    )
      throw Error(
        "Check the selected USD account, connection and available balance.",
      );
  }
  check();
  const real = kind === "real";
  let floor: number[] | undefined;
  if (real) {
    report("Checking real prices for review…");
    const { basket: b } = await price(desk, symbol, mode);
    io.priced?.(b);
    check();
    floor = b.legs.map((l) => l.gross);
    if (Math.min(...floor) <= cost)
      return "A winning leg would not cover the round. No orders.";
    const message = [
      "REAL MONEY · " + account + " · " + symbol,
      (rounds === 1
        ? "One round"
        : "Auto Trade · up to " + rounds + " rounds") +
        " · two orders per round",
      "Under 3 " +
        cash(sizes[mode][0]) +
        " + Over 8 " +
        cash(sizes[mode][1]) +
        " = " +
        cash(cost) +
        " at risk each round.",
      "Maximum total spend " +
        cash(rounds * cost) +
        ". Loss limit " +
        cash(sl) +
        ". Profit target " +
        cash(tp) +
        ".",
      "Uniform model mean per round " +
        cash(b.sum / 10, 3) +
        ". Separate orders can fail or settle on different ticks.",
      "Only continue if you can afford this loss. Confirm this real-money run?",
    ].join("\n\n");
    if (!io.approve(message)) return "Real run cancelled. No orders.";
  }
  let net = 0;
  const used = new Set<number>();
  for (let n = 1; n <= rounds; n++) {
    if (net - cost < -sl)
      return "Stop loss protected. Another full round would exceed the limit.";
    check();
    report("Checking both prices · round " + n);
    const { basket: b, q } = await price(desk, symbol, mode);
    io.priced?.(b);
    check();
    if (b.legs.some((l, i) => l.gross <= cost || l.gross < (floor?.[i] ?? 0)))
      return "Payout fell below the required amount. Stopped before buying.";
    const time = new Date().toISOString();
    const legs: Leg[] = [{}, {}];
    const receipt = () =>
      time +
      " · " +
      symbol +
      " · " +
      cash(cost) +
      " · " +
      legs
        .map(
          (l, i) =>
            codes[i] +
            " " +
            (l.id ? "#" + l.id : "unconfirmed") +
            (l.net === undefined ? "" : " " + cash(l.net)),
        )
        .join(" / ");
    report("Buying both contracts · round " + n);
    save(receipt());
    // Dispatch together, never retry a buy. Follow every confirmed ID even on partial fills.
    let storageError = false;
    const record = () => {
      try {
        save(receipt());
      } catch {
        storageError = true;
      }
    };
    await Promise.allSettled(
      q.map(async (quote, i) => {
        const id = await desk.buy(quote.id, quote.ask);
        if (!Number.isSafeInteger(id) || id <= 0 || used.has(id)) return;
        used.add(id);
        const leg = legs[i];
        leg.id = id;
        record();
        for (let k = 0; k < 12; k++) {
          await io.sleep(1500);
          if (!connected()) return;
          const p = (await desk.contractSnapshot(id)) as Record<
            string,
            unknown
          >;
          const profit = finalProfit(p, id);
          if (profit === null) continue;
          leg.net = cents(profit);
          const t = Number(p.exit_spot_time);
          if (Number.isSafeInteger(t) && t > 0) leg.epoch = t;
          const s = Number(p.exit_spot);
          if (Number.isFinite(s) && s > 0) leg.spot = s;
          record();
          return;
        }
      }),
    );
    const total = legs.every((l) => l.net !== undefined)
      ? legs[0].net! + legs[1].net!
      : null;
    const exits = timing(legs);
    io.append({
      time,
      symbol,
      mode,
      legs,
      net: total,
      timing: exits,
      mean: b.sum / 10,
    });
    if (total === null || storageError)
      return "Incomplete record. Check both contracts in your Deriv statement before restarting.";
    save(null);
    net += total;
    if (
      legs.some(
        (l, i) =>
          l.net !== -b.legs[i].cost &&
          l.net !== b.legs[i].gross - b.legs[i].cost,
      )
    )
      return "Settlement differed from quotes. Check the statement.";
    if (real && exits !== "Matching exits")
      return exits + ". Real run stopped for review.";
    if (net >= tp) return "Take profit reached.";
    if (net <= -sl) return "Stop loss reached.";
    if (!io.active()) return "Stopped after settlement.";
    if (n < rounds) {
      report("Round settled. Waiting for the next pair…");
      await io.sleep(1200);
    }
  }
  return rounds === 1 ? "Round settled." : "Round limit reached.";
}
