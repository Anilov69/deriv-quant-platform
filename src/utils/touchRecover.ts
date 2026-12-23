import type { Account, DerivSession, Quote, QuoteRequest, Tick } from "@/deriv";
import { finalProfit } from "./certificate";
import { cents } from "./targetMath";
import { cash } from "./threePlus";

export const MARKET = "1HZ75V";
export const WINDOWS = 30;
const STAKES = [70, 35] as const;
export const COST = STAKES[0] + STAKES[1];
const types = ["ONETOUCH", "HIGHER"] as const;
export function inputs(): QuoteRequest[] {
  return types.map((contract, i) => ({
    contract,
    barrier: "-0.72",
    duration: 8,
    durationUnit: "t",
    currency: "USD",
    symbol: MARKET,
    stake: STAKES[i] / 100,
  }));
}

// Same fixed-point arithmetic and observation schedule as the paper study.
const units = (x: number) => Math.round(x * 1000000);
export function signal(prior: Tick[]) {
  if (
    prior.length !== 9 ||
    prior.some(
      ({ epoch, quote }, i) =>
        !Number.isSafeInteger(epoch) ||
        epoch <= 0 ||
        !(quote > 0) ||
        !Number.isSafeInteger(units(quote)) ||
        (i > 0 && epoch !== prior[i - 1].epoch + 1),
    )
  )
    throw Error("Need nine consecutive one-second prices.");
  const p = prior.map((t) => units(t.quote));
  const travel = p.slice(1).reduce((s, v, i) => s + Math.abs(v - p[i]), 0);
  const drift = Math.abs(p[8] - p[0]);
  return {
    ...prior[8],
    prior: prior.map((t) => t.quote),
    travel: travel / 1e6,
    drift: drift / 1e6,
    flagged: travel >= 2160000 && drift <= 360000,
  };
}
export type Signal = ReturnType<typeof signal>;
export type Pay = { touch: number; higher: number };
export function outcomes(p: Pay) {
  return [p.higher - COST, p.touch - COST, p.higher + p.touch - COST];
}
export function shape(p: Pay) {
  const [miss, hit] = outcomes(p);
  return miss < 0 && hit >= -miss;
}
type Desk = Pick<
  DerivSession,
  | "accountId"
  | "live"
  | "quoteBundle"
  | "buy"
  | "contractSnapshot"
  | "subscribeTicksFor"
  | "forget"
  | "onTickFor"
>;
export async function prices(d: Desk) {
  const q = await d.quoteBundle(inputs(), true);
  if (
    q.length !== 2 ||
    q[0].id === q[1].id ||
    q.some(
      (v, i) =>
        !v.id?.trim() ||
        cents(v.ask) !== STAKES[i] ||
        cents(v.payout) <= STAKES[i] ||
        v.payout > 100 * v.ask,
    )
  )
    throw Error("Missing or invalid quotes. No new orders.");
  return { q, pay: { touch: cents(q[0].payout), higher: cents(q[1].payout) } };
}
export function sameTick(q: Quote[], s: Signal) {
  return (
    q.length === 2 &&
    q.every(
      (v) =>
        v.spotTime === s.epoch &&
        v.spot !== undefined &&
        units(v.spot) === units(s.quote),
    )
  );
}
export type Fill = {
  id?: number;
  net?: number;
  entry?: number;
  spot?: number;
  exit?: number;
  barrier?: number;
};
export type Round = {
  kind: Account["kind"];
  window: number;
  signal: Signal;
  pay: Pay;
  legs: Fill[];
  net: number | null;
  timing: string;
};
export type Plan = {
  account: string;
  kind: Account["kind"];
  sl: number;
  tp: number;
  rounds: number;
};
export type Progress = {
  windows: number;
  flagged: number;
  seen: number;
  signal?: Signal;
  skipped: number;
};
export type IO = {
  desk: Desk;
  guard: () => { account?: Account; currency: string; balance: number | null };
  active: () => boolean;
  approve: (message: string) => boolean;
  report: (message: string) => void;
  priced: (pay: Pay) => void;
  progress: (p: Progress) => void;
  append: (row: Round) => void;
  save: (s: string | null) => void;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
};
export function problem(p: Plan) {
  if (!p.account || !["demo", "real"].includes(p.kind))
    return "Choose a USD demo or real account.";
  if (!Number.isSafeInteger(p.sl) || p.sl < COST)
    return "Stop loss must cover the full $1.05 round.";
  if (!Number.isSafeInteger(p.tp) || p.tp <= 0)
    return "Enter a positive profit target.";
  if (!Number.isSafeInteger(p.rounds) || p.rounds < 1 || p.rounds > 20)
    return "Choose 1 to 20 rounds.";
  return "";
}
function connected(io: IO, p: Plan) {
  const { account, currency } = io.guard();
  return (
    io.desk.live &&
    io.desk.accountId === p.account &&
    account?.id === p.account &&
    account.kind === p.kind &&
    currency === "USD" &&
    account.currency === "USD"
  );
}
function guard(io: IO, p: Plan) {
  if (!io.active()) throw Error("Stopped before the next purchase.");
  if (!connected(io, p))
    throw Error("Connection or account changed. Run stopped.");
  const b = io.guard().balance;
  if (b === null || !Number.isFinite(b) || b * 100 + 1e-6 < COST)
    throw Error("Available USD balance must cover $1.05.");
}
export function alignment([a, b]: Fill[], epoch: number) {
  if (!a.entry || !b.entry || !a.spot || !b.spot) return "Entry unverified";
  if (a.entry !== b.entry || units(a.spot) !== units(b.spot))
    return "Different entries";
  if (a.entry !== epoch + 1) return "Unexpected entry tick";
  if (
    [a, b].some(
      (l) =>
        l.barrier !== undefined &&
        units(l.barrier) !== -720000 &&
        units(l.barrier) !== units(l.spot!) - 720000,
    )
  )
    return "Barrier mismatch";
  // A touch can settle early. Higher must still use the eighth tick.
  if (
    b.exit !== epoch + 9 ||
    !a.exit ||
    a.exit <= a.entry ||
    a.exit > b.exit ||
    (a.net! < 0 && a.exit !== b.exit)
  )
    return "Window unverified";
  return "Aligned entries";
}
async function settle(
  io: IO,
  p: Plan,
  s: Signal,
  window: number,
  quotes: Quote[],
  pay: Pay,
  ids: Set<number>,
) {
  const legs: Fill[] = [{}, {}];
  const receipt = () =>
    new Date(s.epoch * 1000).toISOString() +
    " · " +
    MARKET +
    " · " +
    legs
      .map(
        (l, i) =>
          types[i] +
          " " +
          cash(STAKES[i]) +
          " " +
          (l.id ? "#" + l.id : "unconfirmed") +
          (l.net === undefined ? "" : " " + cash(l.net)),
      )
      .join(" / ");
  let storageFailed = false;
  function record() {
    try {
      io.save(receipt());
    } catch {
      storageFailed = true;
    }
  }
  // Persist uncertainty before either request. A failed write must prevent both purchases.
  io.save(receipt());
  io.report("Submitting two separate orders. Waiting for both settlements…");
  await Promise.allSettled(
    quotes.map(async (q, i) => {
      const id = await io.desk.buy(q.id, STAKES[i] / 100);
      if (!Number.isSafeInteger(id) || id <= 0 || ids.has(id)) return;
      ids.add(id);
      const leg = legs[i];
      leg.id = id;
      record();
      for (let poll = 0; poll < 12; poll++) {
        // Stop cancels future entries only. Never abandon a confirmed purchase.
        await io.sleep(poll === 0 ? 8500 : 1250);
        if (!connected(io, p)) return;
        const snap = (await io.desk.contractSnapshot(id)) as Record<
          string,
          unknown
        >;
        const profit = finalProfit(snap, id);
        if (profit === null) continue;
        leg.net = cents(profit);
        const start = Number(snap.entry_spot_time),
          spot = Number(snap.entry_spot),
          exit = Number(snap.exit_spot_time);
        if (Number.isSafeInteger(start) && start > 0) leg.entry = start;
        if (Number.isFinite(spot) && spot > 0) leg.spot = spot;
        if (Number.isSafeInteger(exit) && exit > 0) leg.exit = exit;
        if (snap.barrier != null) leg.barrier = Number(snap.barrier);
        record();
        return;
      }
    }),
  );
  const net = legs.some((l) => l.net === undefined)
    ? null
    : legs[0].net! + legs[1].net!;
  const timing = alignment(legs, s.epoch);
  io.append({ kind: p.kind, window, signal: s, pay, legs, net, timing });
  if (net === null || storageFailed)
    throw Error(
      "Incomplete round. Check both contracts in your Deriv statement. No automatic retry.",
    );
  io.save(null);
  if (
    legs.some(
      (l, i) =>
        l.net !== -STAKES[i] && l.net !== cents(quotes[i].payout) - STAKES[i],
    )
  )
    throw Error("Settlement differs from quotes. Run stopped.");
  if (timing !== "Aligned entries")
    throw Error(timing + ". Check the two contracts before continuing.");
  if (net === -COST)
    throw Error(
      "Both contracts lost. Check both settlements before continuing.",
    );
  return net;
}
export async function runRecover(p: Plan, io: IO) {
  const invalid = problem(p);
  if (invalid) throw Error(invalid);
  guard(io, p);
  const { desk } = io;
  let floor: Pay | undefined;
  if (p.kind === "real") {
    io.report("Reading prices for real-money review…");
    floor = (await prices(desk)).pay;
    io.priced(floor);
    guard(io, p);
    if (!shape(floor)) return "Quote fails the payoff check. No orders.";
    if (
      !io.approve(
        [
          "REAL MONEY · " + p.account + " · " + MARKET,
          p.rounds === 1
            ? "One qualifying round"
            : "Auto Trade · up to " +
              p.rounds +
              " qualifying rounds without further confirmation",
          "8 ticks, −0.72 barrier. One Touch $0.70 + Higher $0.35. Minimum gross payouts " +
            cash(floor.touch) +
            " and " +
            cash(floor.higher) +
            ".",
          "Two separate orders. You can lose $1.05 per round. Maximum spend " +
            cash(COST * p.rounds) +
            ". Stop loss " +
            cash(p.sl) +
            ", target " +
            cash(p.tp) +
            ".",
          "Up to 30 windows (about five minutes). No proven edge. Confirm this real-money run?",
        ].join("\n\n"),
      )
    )
      return "Cancelled. No orders placed.";
    guard(io, p);
  }
  const previous = desk.onTickFor;
  const tape: Tick[] = [];
  const ids = new Set<number>();
  let count = 0,
    windows = 0,
    flagged = 0,
    skipped = 0,
    rounds = 0,
    total = 0,
    problemWithFeed = "",
    last = io.now();
  let candidate: Signal | undefined,
    waiting = false;
  const update = () =>
    io.progress({
      windows,
      flagged,
      skipped,
      seen: tape.length,
      signal: candidate,
    });
  const receive = (symbol: string, t: Tick) => {
    if (symbol !== MARKET || problemWithFeed || !io.active()) return;
    if (
      !Number.isSafeInteger(t.epoch) ||
      t.epoch <= 0 ||
      !Number.isFinite(t.quote) ||
      t.quote <= 0 ||
      (count && t.epoch !== tape[tape.length - 1]!.epoch + 1)
    ) {
      problemWithFeed = "Gap or invalid tick. Start a new scan.";
      return;
    }
    last = io.now();
    tape.push(t);
    count++;
    if (tape.length > 9) tape.shift();
    if (count < 9) {
      update();
      return;
    }
    // Match the CSV. The ninth observed price is signal 1, then one every ten ticks.
    if (windows === WINDOWS || (count - 9) % 10 !== 0) return;
    candidate = signal(tape);
    windows++;
    if (candidate.flagged) flagged++;
    if (waiting && candidate.flagged) skipped++;
    update();
  };
  let sub = "";
  io.report("Reading nine fresh prices…");
  desk.onTickFor = receive;
  try {
    sub = await desk.subscribeTicksFor(MARKET);
    if (!sub) throw Error("Could not confirm the tick subscription.");
    let processed = 0;
    while (rounds < p.rounds) {
      if (!io.active()) return "Stopped. No further orders.";
      if (problemWithFeed) throw Error(problemWithFeed);
      if (io.now() - last > 4500)
        throw Error("Tick feed stalled. Run stopped.");
      guard(io, p);
      if (total + p.sl < COST)
        return "Stop loss protected. Another full loss could exceed the limit.";
      if (processed >= WINDOWS) return "30 windows checked. Run complete.";
      if (!candidate || processed === windows) {
        await io.sleep(40);
        continue;
      }
      processed = windows;
      const s = candidate;
      if (!s.flagged) {
        io.report(
          "Waiting · " +
            [
              s.travel < 2.16 ? "travel below 2.16" : "",
              s.drift > 0.36 ? "displacement above 0.36" : "",
            ]
              .filter(Boolean)
              .join(" and ") +
            ".",
        );
        continue;
      }
      const received = last;
      const stale = () =>
        !!problemWithFeed ||
        tape[tape.length - 1]?.epoch !== s.epoch ||
        io.now() - received >= 900;
      if (stale()) {
        skipped++;
        update();
        io.report("Skipped a late signal.");
        continue;
      }
      io.report("Signal matched. Checking both prices…");
      const { q, pay } = await prices(desk);
      guard(io, p);
      io.priced(pay);
      if (stale() || !sameTick(q, s)) {
        skipped++;
        update();
        io.report("Skipped · both quotes must match the signal tick.");
        continue;
      }
      if (
        !shape(pay) ||
        (floor && (pay.touch < floor.touch || pay.higher < floor.higher))
      ) {
        skipped++;
        update();
        io.report("Skipped · payout below the required level.");
        continue;
      }
      waiting = true;
      total += await settle(io, p, s, processed, q, pay, ids);
      waiting = false;
      // A signal while settlement was pending is never queued for later entry.
      processed = windows;
      rounds++;
      if (total >= p.tp) return "Take profit reached.";
      if (total <= -p.sl) return "Stop loss reached.";
      if (!io.active()) return "Stopped after settlement.";
      io.report("Both settled. Waiting for a fresh signal…");
    }
    return rounds === 1 ? "Round settled." : "Round limit reached.";
  } finally {
    if (desk.onTickFor === receive) desk.onTickFor = previous;
    if (sub && desk.live && desk.accountId === p.account)
      void desk.forget(sub).catch(() => {});
  }
}
