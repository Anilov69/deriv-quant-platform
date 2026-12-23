import { it, expect, vi } from "vitest";
import type { Quote, Tick } from "../src/deriv";
import {
  signal,
  inputs,
  outcomes,
  shape,
  sameTick,
  alignment,
  MARKET,
  runRecover,
  type Round,
  type Plan,
  type IO,
  type Progress,
} from "../src/utils/touchRecover";

const path = [100, 100.27, 100, 100.27, 100, 100.27, 100, 100.27, 100];
function tape(p: number[] = path) {
  return p.map((quote, i) => ({ quote, epoch: 100 + i }));
}
it("uses exactly eight prior changes and inclusive fixed-point thresholds", () => {
  expect(signal(tape())).toMatchObject({
    flagged: true,
    travel: 2.16,
    drift: 0,
    epoch: 108,
  });
  expect(signal(tape([...path.slice(0, -1), 100.36])).flagged).toBe(false);
  expect(
    signal(tape([100, 101, 100, 101, 100, 101, 100, 101, 100.36])).flagged,
  ).toBe(true);
  expect(
    signal(tape([100, 101, 100, 101, 100, 101, 100, 101, 100.37])).flagged,
  ).toBe(false);
  expect(signal(tape(path.map((x, i) => (i === 8 ? 100.01 : x)))).flagged).toBe(
    false,
  );
  expect(() => signal(tape().slice(1))).toThrow();
  const g = tape();
  g[5].epoch++;
  expect(() => signal(g)).toThrow();
});
it("requests exactly the paper contracts", () => {
  expect(inputs()).toEqual(
    ["ONETOUCH", "HIGHER"].map((contract, i) => ({
      symbol: "1HZ75V",
      stake: i ? 0.35 : 0.7,
      currency: "USD",
      duration: 8,
      durationUnit: "t",
      barrier: "-0.72",
      contract,
    })),
  );
  expect(outcomes({ touch: 170, higher: 44 })).toEqual([-61, 65, 109]);
  expect(shape({ touch: 166, higher: 44 })).toBe(true);
  expect(shape({ touch: 165, higher: 44 })).toBe(false);
});
it("requires both proposals to use the signal price and timestamp", () => {
  const s = signal(tape());
  const q = { id: "a", ask: 0.7, payout: 1.7, spotTime: s.epoch, spot: 100 };
  expect(sameTick([q, q], s)).toBe(true);
  for (const bad of [
    { spot: 100.01 },
    { spotTime: 107 },
    { spotTime: undefined },
    { spot: undefined },
  ])
    expect(sameTick([q, { ...q, ...bad }], s)).toBe(false);
});
it("checks shared entry, not just matching exits, and allows a successful early touch", () => {
  const a = { entry: 109, spot: 300, exit: 112, net: 100, barrier: 299.28 },
    b = { ...a, exit: 117, net: 9 };
  expect(alignment([a, b], 108)).toBe("Aligned entries");
  for (const bad of [
    { entry: 110 },
    { entry: 0 },
    { spot: 300.01 },
    { exit: 116 },
    { barrier: 300 },
  ])
    expect(alignment([a, { ...b, ...bad }], 108)).not.toBe("Aligned entries");
  expect(alignment([a, b], 107)).not.toBe("Aligned entries");
});
function harness(real = false) {
  const p: Plan = {
    account: "A",
    kind: real ? "real" : "demo",
    sl: 315,
    tp: 200,
    rounds: 1,
  };
  const account = { id: "A", kind: p.kind, currency: "USD", label: "test" };
  const control = {
    now: 0,
    active: true,
    balance: 10,
    epoch: 99,
    matched: true,
    profits: [100, 9],
    allow: false,
  };
  const rows: Round[] = [];
  const states: Progress[] = [];
  const report = vi.fn();
  const save = vi.fn();
  const approve = vi.fn((_s: string) => control.allow);
  const quotes = (): Quote[] =>
    [0.7, 0.35].map((ask, i) => ({
      id: i ? "H" : "T",
      ask,
      payout: i ? 0.44 : 1.7,
      spot: 100,
      spotTime: control.epoch,
    }));
  const quoteBundle = vi.fn(async () => quotes());
  const ids = new Map<number, { index: number; signal: number }>();
  const buy = vi.fn(async (id: string, _max: number) => {
    const key = ids.size + 1;
    ids.set(key, { index: id === "H" ? 1 : 0, signal: control.epoch });
    return key;
  });
  const contractSnapshot = vi.fn(async (id: number): Promise<unknown> => {
    const r = ids.get(id)!;
    return {
      contract_id: id,
      entry_spot_time: r.signal + 1,
      entry_spot: "100.00",
      exit_spot_time: r.signal + 9,
      profit: String(control.profits[r.index] / 100),
      is_sold: 1,
    };
  });
  const forget = vi.fn(async () => {});
  const io: IO = {
    desk: {
      live: true,
      accountId: "A",
      quoteBundle,
      buy,
      contractSnapshot,
      subscribeTicksFor: async () => "subscription",
      forget,
      onTickFor: null,
    },
    active: () => control.active,
    guard: () => ({ account, balance: control.balance, currency: "USD" }),
    now: () => control.now,
    approve,
    save,
    priced: vi.fn(),
    report,
    progress: (s) => states.push(s),
    append: (r) => rows.push(r),
    sleep: async (ms) => {
      // Both legs sleep concurrently while market ticks keep arriving.
      const polls =
        ms === 40 ? 1 : ms === 8500 && control.epoch % 10 === 8 ? 9 : 0;
      for (let i = 0; i < polls; i++) {
        control.now += 1000;
        const epoch = ++control.epoch;
        if (epoch > 405) throw Error("Exceeded observation limit");
        const tick: Tick = {
          epoch,
          quote: control.matched && epoch % 2 ? 100.27 : 100,
        };
        io.desk.onTickFor?.(MARKET, tick);
      }
    },
  };
  return {
    p,
    io,
    control,
    rows,
    states,
    buy,
    approve,
    save,
    contractSnapshot,
    quotes,
    quoteBundle,
    account,
    forget,
  };
}
it("executes a single matched pair and settles both, then releases the tick stream", async () => {
  const { io, p, buy, rows, save, forget, approve } = harness();
  expect(await runRecover(p, io)).toMatch(/settled/);
  expect(buy.mock.calls).toEqual([
    ["T", 0.7],
    ["H", 0.35],
  ]);
  expect(approve).not.toHaveBeenCalled();
  expect(rows[0]).toMatchObject({
    net: 109,
    window: 1,
    timing: "Aligned entries",
  });
  expect(save).toHaveBeenLastCalledWith(null);
  expect(forget).toHaveBeenCalledWith("subscription");
  expect(io.desk.onTickFor).toBeNull();
});
it("checks 30 non-overlapping windows without buying on quiet prices", async () => {
  const { io, p, states, buy, control } = harness();
  control.matched = false;
  expect(await runRecover(p, io)).toMatch(/30 windows/);
  expect(buy).not.toHaveBeenCalled();
  expect(states.filter((s) => s.signal).map((s) => s.signal?.epoch)).toEqual(
    Array.from({ length: 30 }, (_, i) => 108 + 10 * i),
  );
});
it("automates only after fresh real approval", async () => {
  const { io, p, buy, approve, control, rows, quoteBundle } = harness(true);
  control.allow = true;
  expect(await runRecover({ ...p, rounds: 3 }, io)).toMatch(/Take profit/);
  expect(approve).toHaveBeenCalledTimes(1);
  expect(approve.mock.calls[0][0]).toContain("Maximum spend $3.15");
  expect(quoteBundle).toHaveBeenCalledTimes(3);
  expect(rows.map((r) => r.signal.epoch)).toEqual([108, 118]);
  expect(buy).toHaveBeenCalledTimes(4);
});
it("cancels a real run without subscribing or placing orders", async () => {
  const { io, p, buy, states } = harness(true);
  expect(await runRecover(p, io)).toMatch(/Cancelled/);
  expect(states).toHaveLength(0);
  expect(buy).not.toHaveBeenCalled();
});
it("reserves the entire $1.05 for potential misalignment before each purchase", async () => {
  const { io, p, control, buy } = harness();
  control.profits = [-70, 9];
  expect(await runRecover({ ...p, sl: 165, rounds: 4 }, io)).toMatch(
    /protected/,
  );
  expect(buy).toHaveBeenCalledTimes(2);
});
it("honors the auto round cap", async () => {
  const { io, p, buy } = harness();
  expect(await runRecover({ ...p, rounds: 2, tp: 999 }, io)).toMatch(
    /Round limit/,
  );
  expect(buy).toHaveBeenCalledTimes(4);
});
it.each([
  "balance",
  "switched",
  "real",
  "currency",
  "socket",
  "stopped",
  "SL",
  "TP",
  "limit",
  "marker",
  "bad quote",
  "feed gap",
  "missing ID",
])("refuses unsafe entries · %s", async (reason) => {
  const { io, p, control, account, buy, quotes, quoteBundle } = harness();
  switch (reason) {
    case "balance":
      control.balance = 1.04;
      break;
    case "switched":
      io.desk.accountId = "other";
      break;
    case "real":
      account.kind = "real";
      break;
    case "currency":
      account.currency = "UGX";
      break;
    case "socket":
      io.desk = { ...io.desk, live: false };
      break;
    case "stopped":
      quoteBundle.mockImplementation(async () => {
        control.active = false;
        return quotes();
      });
      break;
    case "SL":
      p.sl = 104;
      break;
    case "TP":
      p.tp = 0;
      break;
    case "limit":
      p.rounds = 21;
      break;
    case "marker":
      io.save = () => {
        throw Error();
      };
      break;
    case "bad quote":
      quoteBundle.mockResolvedValue([quotes()[0], quotes()[0]]);
      break;
    case "feed gap":
      io.sleep = async () => {
        io.desk.onTickFor?.(MARKET, { epoch: 9, quote: 10 });
        io.desk.onTickFor?.(MARKET, { epoch: 11, quote: 12 });
      };
      break;
    case "missing ID":
      io.desk.subscribeTicksFor = async () => "";
      break;
  }
  await expect(runRecover(p, io)).rejects.toThrow();
  expect(buy).not.toHaveBeenCalled();
});
it.each(["stale", "tick moved", "lost shape", "worse real price"])(
  "skips a match when prices are unsafe · %s",
  async (reason) => {
    const { io, p, control, buy, quotes, quoteBundle } = harness(
      reason === "worse real price",
    );
    control.allow = true;
    let counter = 0;
    quoteBundle.mockImplementation(async () => {
      const pair = quotes();
      if (reason === "stale") control.now += 950;
      if (reason === "tick moved") pair[1].spotTime = 1;
      if (reason === "lost shape") pair[0].payout = 1.6;
      if (reason === "worse real price" && counter++ > 0) pair[0].payout = 1.69;
      return pair;
    });
    await runRecover(p, io);
    expect(buy).not.toHaveBeenCalled();
  },
);
it("still settles the other leg on unknown purchase status and never retries", async () => {
  const { io, p, buy, rows, save } = harness();
  buy.mockRejectedValueOnce(Error("unknown"));
  await expect(runRecover({ ...p, rounds: 5 }, io)).rejects.toThrow(
    /Incomplete/,
  );
  expect(buy).toHaveBeenCalledTimes(2);
  expect(rows[0].net).toBeNull();
  expect(rows[0].legs[1].net).toBe(9);
  expect(save).not.toHaveBeenCalledWith(null);
});
it("never reuses a contract ID or assumes a missing settlement was a loss", async () => {
  const { io, p, buy, save } = harness();
  buy.mockResolvedValue(1);
  await expect(runRecover(p, io)).rejects.toThrow(/Incomplete/);
  expect(save).not.toHaveBeenCalledWith(null);
});
it("keeps polling confirmed IDs after Stop", async () => {
  const { io, p, buy, rows } = harness();
  io.active = () => buy.mock.calls.length === 0;
  expect(await runRecover({ ...p, rounds: 3 }, io)).toMatch(
    /Stopped after settlement/,
  );
  expect(rows[0].net).toBe(109);
  expect(buy).toHaveBeenCalledTimes(2);
});
it("stops on misalignment and records the full loss", async () => {
  const { io, p, buy, control, rows, contractSnapshot } = harness();
  control.profits = [-70, -35];
  contractSnapshot.mockResolvedValueOnce({
    contract_id: 1,
    is_sold: 1,
    profit: "-0.70",
    entry_spot_time: 110,
    entry_spot: 101,
    exit_spot_time: 118,
  });
  await expect(runRecover({ ...p, rounds: 5 }, io)).rejects.toThrow(
    /Different entries/,
  );
  expect(buy).toHaveBeenCalledTimes(2);
  expect(rows[0].net).toBe(-105);
});
