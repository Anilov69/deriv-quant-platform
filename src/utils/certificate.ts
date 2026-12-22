import type { Quote, QuoteRequest } from "@/deriv";

const types = { M: "DIGITMATCH", D: "DIGITDIFF", U: "DIGITUNDER", O: "DIGITOVER" };
export const digits = Array.from({ length: 10 }, (_, i) => i);
export const catalog = ["M", "D", "U", "O"].flatMap(t =>
  digits.map(k => t + k).filter(code => code !== "U0" && code !== "O9"));

export function requests(codes: string, symbol: string, usd: string): QuoteRequest[] {
  const names = codes.trim().toUpperCase().split(/[\s,]+/);
  if (!symbol || !/^\d{1,5}(\.\d{1,2})?$/.test(usd) || Number(usd) <= 0)
    throw Error("Select a symbol and enter a positive dollar amount with at most two decimals.");
  if (new Set(names).size !== names.length || names.some(n => !catalog.includes(n)))
    throw Error("Use distinct codes such as M0 M1 M3 U7.");
  return names.map(n => ({ symbol, stake: Number(usd), currency: "USD", duration: 1,
    durationUnit: "t", contract: types[n[0] as keyof typeof types], barrier: n[1] }));
}

function cents(n: number) {
  const v = Math.round(n * 100);
  if (!Number.isSafeInteger(v) || v <= 0 || v > 1e10 || Math.abs(v - 100 * n) > 1e-6)
    throw Error("Invalid price or unsupported precision.");
  return v;
}

export function analyze(inputs: QuoteRequest[], quotes: Quote[]) {
  if (!inputs.length || quotes.length !== inputs.length || new Set(quotes.map(q => q.id)).size !== inputs.length)
    throw Error("Missing or duplicate proposal.");
  const rows = inputs.map((input, i) => {
    const { id, ask, payout } = quotes[i];
    const c = cents(ask), g = cents(payout), k = Number(input.barrier);
    const t = Object.keys(types).find(key => types[key as keyof typeof types] === input.contract);
    if (!t || !catalog.includes(t + k) || !id || c !== cents(input.stake) ||
        input.symbol !== inputs[0].symbol || input.duration !== 1 || input.durationUnit !== "t" || input.currency !== "USD")
      throw Error("Proposal terms do not match.");
    const wins = digits.map(d => t === "M" ? d === k : t === "D" ? d !== k : t === "U" ? d < k : d > k);
    return { id, c, g, k, t, wins, name: t + k };
  });
  const cost = rows.reduce((s,r) => s+r.c, 0);
  const net = digits.map(d => rows.reduce((s,r) => s+(r.wins[d] ? r.g : 0), -cost));
  // A common denominator keeps every difference constraint exact.
  function gcd(a: bigint, b: bigint): bigint { return b ? gcd(b, a % b) : a; }
  const L = rows.reduce((a,r) => a / gcd(a, BigInt(r.g)) * BigInt(r.g), 1n);
  const edges: [number,number,bigint][] = [[0,10,L],[10,0,-L]];
  for (const d of digits) edges.push([d+1,d,0n]);
  for (const {t,k,c,g} of rows) {
    const x = L * BigInt(c) / BigInt(g);
    edges.push(t === "M" ? [k,k+1,x] : t === "D" ? [k+1,k,x-L] :
      t === "U" ? [0,k,x] : [k+1,10,x]);
  }
  const f = Array<bigint>(11).fill(0n);
  let changed = false;
  for (let pass = 0; pass < 11; pass++) {
    changed = false;
    for (const [u,v,w] of edges) if (f[v] > f[u]+w) {
      f[v] = f[u]+w;
      changed = true;
    }
    if (!changed) break;
  }
  const witness = changed ? null : digits.map(i => Number((f[i+1]-f[i])*10000n/L)/100);
  return { rows, cost, net, witness, mean: net.reduce((a,b) => a+b,0)/10 };
}

export type Book = ReturnType<typeof analyze>;
export function validateOrder(b: Book, balance: number | null) {
  if (!b.witness || b.rows.length > 4) throw Error("Review only. Check pricing and basket size.");
  if (balance === null || !Number.isFinite(balance) || balance * 100 + 1e-6 < b.cost)
    throw Error("Insufficient or unavailable USD balance.");
}

export function checkRefresh(before: Book, after: Book) {
  if (before.rows.length !== after.rows.length || before.rows.some((r,i) =>
    r.name !== after.rows[i].name || r.c !== after.rows[i].c || r.g !== after.rows[i].g))
    throw Error("Prices changed. Review a new quote.");
}

export function finalProfit(payload: unknown, id: number): number | null {
  const p = payload as Record<string, unknown> | null;
  if (!p || Number(p.contract_id) !== id || Number(p.is_sold) !== 1) return null;
  if (typeof p.profit !== "number" && typeof p.profit !== "string") return null;
  return String(p.profit).trim() && Number.isFinite(Number(p.profit)) ? Number(p.profit) : null;
}
