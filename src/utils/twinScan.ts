import { price } from "./threePlus";
import type { Basket } from "./genesis";

export const universe = [
  "1HZ10V",
  "1HZ25V",
  "1HZ50V",
  "1HZ75V",
  "1HZ100V",
  "R_100",
];
export type Result = { symbol: string; basket: Basket; time: string };
export const eligible = (b: Basket, mode: number) =>
  b.hits === mode * 2 && b.sum >= -b.cost;
export const percent = (b: Basket) => (10 * b.sum) / b.cost;
export function grade(b: Basket) {
  const x = -percent(b);
  return x < 0
    ? "Positive estimate · verify"
    : x === 0
      ? "Break-even"
      : x < 3
        ? "Low cost"
        : x < 5
          ? "Moderate cost"
          : x < 8
            ? "High cost"
            : "Very high cost";
}
// Only retain payouts. Proposal IDs must never be reused for trading.
export async function compare(
  desk: Parameters<typeof price>[0],
  available: string[],
  preferred: string,
  mode: number,
  stake: number,
  active: () => boolean,
  status: (s: string) => void,
  sleep: (n: number) => Promise<void>,
) {
  const markets = universe.filter((s) => available.includes(s));
  const rows: Result[] = [],
    missing: string[] = [];
  const current = () => {
    if (!active() || !desk.live) throw Error("Scan stopped. No orders placed.");
  };
  for (const [i, symbol] of markets.entries()) {
    current();
    if (i) await sleep(2100);
    current();
    status("Checking " + symbol + " · " + (i + 1) + " / " + markets.length);
    try {
      const { basket } = await price(desk, symbol, mode, stake);
      rows.push({ symbol, basket, time: new Date().toLocaleTimeString() });
    } catch (e) {
      if (
        (e as { code?: string })?.code === "RateLimit" ||
        /rate.?limit/i.test(String(e))
      )
        throw Error(
          "Deriv paused quotes. Wait a minute before scanning again.",
        );
      missing.push(symbol);
    }
    current();
  }
  rows.sort(
    (a, b) =>
      Number(eligible(b.basket, mode)) - Number(eligible(a.basket, mode)) ||
      b.basket.sum - a.basket.sum ||
      b.basket.minWin - a.basket.minWin ||
      Number(b.symbol === preferred) - Number(a.symbol === preferred),
  );
  return { rows, missing, best: rows.find((r) => eligible(r.basket, mode)) };
}
