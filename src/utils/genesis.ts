import type { QuoteRequest, Quote } from "@/deriv";
import { catalog, digits, requests } from "./certificate";

export { digits };
export const codes = [...catalog, "EVEN", "ODD"];
export const pack = (list: number[]) =>
  list.reduce((mask, d) => mask | (1 << d), 0);
export const nameOf = (code: string) =>
  code === "EVEN"
    ? "Even"
    : code === "ODD"
      ? "Odd"
      : (
          { M: "Match", D: "Differs", O: "Over", U: "Under" } as Record<
            string,
            string
          >
        )[code[0]] +
        " " +
        code[1];
export function wins(code: string, d: number) {
  const k = Number(code[1]);
  switch (code[0]) {
    case "M":
      return d === k;
    case "D":
      return d !== k;
    case "U":
      return d < k;
    case "O":
      return code === "ODD" ? d % 2 === 1 : d > k;
    case "E":
      return d % 2 === 0;
    default:
      throw Error("Unknown digit contract.");
  }
}
export interface Offer {
  code: string;
  cost: number;
  gross: number;
}
export interface Goal {
  unit: number;
  loss: number;
  profit: number;
  hits: number;
  ratio: number;
  pins: number;
}
export interface Basket {
  legs: Offer[];
  cost: number;
  net: number[];
  hits: number;
  minWin: number;
  loss: number;
  sum: number;
}
export type Prices = {
  offers: Offer[];
  missing: string[];
  unit: number;
  symbol: string;
  multi: boolean;
  start: number;
  end: number;
};
export function hundredths(value: string) {
  const s = value.trim().replace(",", ".");
  if (!/^(?:\d{1,4}(?:\.\d{0,2})?|\.\d{1,2})$/.test(s)) return -1;
  return Math.round(Number(s) * 100);
}
function checkUnit(v: number) {
  if (!Number.isInteger(v) || v < 35 || v > 10000)
    throw Error("Use a base stake from $0.35 to $100.");
}
export function example(unit: number, multi: boolean): Prices {
  checkUnit(unit);
  const offers: Offer[] = [];
  for (const n of multi ? [1, 2, 3] : [1]) {
    for (const code of codes) {
      const cost = n * unit;
      const count = digits.filter((d) => wins(code, d)).length;
      // Synthetic rates only, rounded down to the cent at each actual size.
      const factor = code.startsWith("M")
        ? 894
        : code.startsWith("D")
          ? 970
          : code === "ODD" || code === "EVEN"
            ? 975
            : 950;
      offers.push({
        code,
        cost,
        gross: Math.floor((cost * factor) / (100 * count)),
      });
    }
  }
  return { offers, missing: [], unit, multi, symbol: "", start: 0, end: 0 };
}

export function proposal(
  code: string,
  symbol: string,
  cost: number,
): QuoteRequest {
  if (code === "EVEN" || code === "ODD")
    return {
      symbol,
      contract: "DIGIT" + code,
      duration: 1,
      durationUnit: "t",
      stake: cost / 100,
      currency: "USD",
    };
  return requests(code, symbol, (cost / 100).toFixed(2))[0];
}
function valid(offer: Offer, unit: number) {
  return (
    codes.includes(offer.code) &&
    [unit, 2 * unit, 3 * unit].includes(offer.cost) &&
    Number.isSafeInteger(offer.gross) &&
    offer.gross > offer.cost &&
    offer.gross <= 100 * offer.cost
  );
}
// The page only receives a proposal function. A snapshot has no order IDs.
export async function capture(
  symbol: string,
  unit: number,
  multi: boolean,
  price: (r: QuoteRequest) => Promise<Quote>,
  current: () => boolean,
  progress: (done: number, total: number) => void,
): Promise<Prices> {
  checkUnit(unit);
  if (!symbol) throw Error("Select a digit market.");
  const start = Date.now(),
    offers: Offer[] = [],
    missing: string[] = [],
    ids = new Set<string>();
  const guard = () => {
    if (!current()) throw Error("Scan cancelled or account changed.");
  };
  const list = multi ? [1, 2, 3] : [1];
  let done = 0;
  for (const n of list)
    for (const code of codes) {
      guard();
      const cost = unit * n;
      try {
        const q = await price(proposal(code, symbol, cost));
        const offer = { code, cost, gross: Math.round(q.payout * 100) };
        if (
          !q.id ||
          ids.has(q.id) ||
          q.ask !== cost / 100 ||
          Math.abs(offer.gross - q.payout * 100) > 1e-5 ||
          !valid(offer, unit)
        )
          throw Error("Invalid quote");
        ids.add(q.id);
        offers.push(offer);
      } catch (error) {
        if (
          error instanceof Error &&
          ["RateLimit", "Timeout", "Closed", "Socket"].includes(
            String((error as { code?: string }).code),
          )
        )
          throw error;
        missing.push(code + " ×" + n);
      }
      guard();
      progress(++done, list.length * codes.length);
    }
  if (!offers.length)
    throw Error("No valid USD digit quotes returned for this market.");
  return { offers, missing, unit, multi, symbol, start, end: Date.now() };
}

export function evaluate(legs: Offer[]): Basket {
  const cost = legs.reduce((n, o) => n + o.cost, 0);
  const net = digits.map((d) =>
    legs.reduce((n, o) => n + (wins(o.code, d) ? o.gross : 0), -cost),
  );
  const positive = net.filter((n) => n > 0);
  return {
    legs,
    cost,
    net,
    hits: positive.length,
    minWin: positive.length ? Math.min(...positive) : 0,
    loss: Math.max(0, -Math.min(...net)),
    sum: net.reduce((a, b) => a + b, 0),
  };
}
export function original(offers: Offer[], unit: number) {
  const legs = offers.filter(
    (o) => o.cost === unit && ["M0", "M1", "M2"].includes(o.code),
  );
  return legs.length === 3 ? evaluate(legs) : null;
}
export function ratioOf(b: Basket) {
  return b.loss ? b.minWin / b.loss : Infinity;
}

export function search(offers: Offer[], goal: Goal) {
  const { unit, pins, hits, profit, loss, ratio } = goal;
  checkUnit(unit);
  if (
    ![pins, hits, profit, loss, ratio].every(Number.isSafeInteger) ||
    pins < 0 ||
    pins > 1023 ||
    hits < 1 ||
    hits > 10 ||
    profit < 1 ||
    loss < 0 ||
    ratio < 0 ||
    ratio > 999999
  )
    throw Error("Check the payoff targets.");
  const groups = new Map<string, Offer[]>(),
    seen = new Set<string>();
  for (const o of offers) {
    const id = o.code + "@" + o.cost;
    if (!valid(o, unit) || seen.has(id))
      throw Error("Invalid or duplicate contract price.");
    seen.add(id);
    const group = groups.get(o.code) ?? [];
    group.push(o);
    groups.set(o.code, group);
  }
  const menu = [...groups].map(([code, legs]) => ({
    legs,
    paid: digits.filter((d) => wins(code, d)),
  }));
  let count = 0,
    matched = 0,
    pinned = 0,
    safe = 0,
    profitable = 0,
    covered = 0;
  let best: Basket | null = null,
    highestMean: Basket | null = null,
    broadest: Basket | null = null;
  const frontier: Array<Basket | null> = Array(11).fill(null);
  const path: Offer[] = [],
    gross = Array(10).fill(0) as number[];
  // Iterate codes in one direction. Each code can be picked at one priced size or skipped.
  function walk(from: number, cost: number) {
    for (let i = from; i < menu.length; i++) {
      const item = menu[i];
      for (const o of item.legs) {
        const total = cost + o.cost;
        if (total > 4 * unit) continue;
        for (const d of item.paid) gross[d] += o.gross;
        path.push(o);
        assess(total);
        if (total < 4 * unit) walk(i + 1, total);
        path.pop();
        for (const d of item.paid) gross[d] -= o.gross;
      }
    }
  }
  function assess(cost: number) {
    count++;
    let minWin = Infinity,
      down = 0,
      sum = 0,
      mask = 0,
      k = 0;
    for (let d = 0; d < 10; d++) {
      const net = gross[d] - cost;
      sum += net;
      if (net > 0) {
        k++;
        mask |= 1 << d;
        minWin = Math.min(net, minWin);
      } else down = Math.max(down, -net);
    }
    if (!k || (mask & pins) !== pins) return;
    pinned++;
    if (down > loss) return;
    safe++;
    if (minWin < profit) return;
    profitable++;
    const prev = frontier[k];
    // Cross multiplication avoids rounding a ratio over the requested threshold.
    const better =
      !prev ||
      minWin * prev.loss > prev.minWin * down ||
      (minWin * prev.loss === prev.minWin * down && cost < prev.cost);
    let result: Basket | undefined;
    const save = () => (result ??= evaluate([...path]));
    if (better) frontier[k] = save();
    if (k < hits) return;
    covered++;
    if (minWin * 100 < ratio * down) return;
    matched++;
    if (
      !best ||
      cost < best.cost ||
      (cost === best.cost &&
        (sum > best.sum ||
          (sum === best.sum &&
            (k > best.hits || (k === best.hits && minWin > best.minWin)))))
    )
      best = save();
    if (
      !highestMean ||
      sum > highestMean.sum ||
      (sum === highestMean.sum && cost < highestMean.cost)
    )
      highestMean = save();
    if (
      !broadest ||
      k > broadest.hits ||
      (k === broadest.hits &&
        (sum > broadest.sum || (sum === broadest.sum && cost < broadest.cost)))
    )
      broadest = save();
  }
  walk(0, 0);
  return {
    count,
    matched,
    pinned,
    safe,
    profitable,
    covered,
    frontier,
    best: best as Basket | null,
    highestMean: highestMean as Basket | null,
    broadest: broadest as Basket | null,
  };
}
