import { expect, it, vi } from "vitest";
import {
  research,
  example,
  initial,
  planner,
  replay,
  edge,
  audit,
  quoteInput,
  readLimits,
} from "@/utils/targetMath";
import {
  execute,
  type RoundIO,
  sample,
  summarize,
  sessionStop,
} from "@/utils/targetRun";
const table = example(35),
  r = research(initial, table);
it("accepts independent amounts and validates cent precision and exposure", () => {
  expect(readLimits(".41", "1.17", "0,12", 9, 10)).toEqual({
    unit: 41,
    risk: 117,
    goal: 12,
    turns: 9,
    budget: 10,
  });
  for (const v of ["", "0.34", "-1", "0.351", "Infinity", "1e2"])
    expect(typeof readLimits(v, "1", "1", 8, 10)).toBe("string");
  expect(readLimits("0.55", "0.50", "1", 8, 10)).toMatch(/Stop loss/);
  expect(readLimits("1", "10", "51", 8, 10)).toMatch(/together/);
});
it("identifies a TP overshoot from the five-trade demo sequence", () => {
  const c = { ...initial, goal: 140, risk: 140 };
  let x = 0;
  [-35, -35, 126, 75, 12].forEach((v, i) => {
    x += v;
    if (i < 4) expect(sessionStop(c, x, i + 1)).toBe("");
  });
  expect(sessionStop(c, x, 5)).toContain("Take profit reached · +$1.43");
  expect(sessionStop(c, -115, 5)).toContain("$0.25 left");
  expect(sessionStop(c, 10, 8)).toContain("Trade limit");
});
it("distinguishes the cost filter from an unreachable target", () => {
  const tight = research({ ...initial, budget: 0 }, table);
  expect(tight.noTrade(0, 8)).toContain("Cost filter");
  expect(research({ ...initial, goal: 4000 }, table).noTrade(0, 1)).toContain(
    "out of reach",
  );
});
it("uses the existing P&L and ticket count after single-step or pause", async () => {
  const { io, desk } = make();
  const rows: Parameters<typeof io.append>[0][] = [];
  io.append = (row) => {
    rows.push(row);
  };
  const step = () => execute(initial, "R_10", r.policy, io, rows.slice(), true);
  expect(await step()).toContain("One trade settled");
  expect(rows).toHaveLength(1);
  expect(await step()).toContain("Stop loss reached");
  expect(await step()).toContain("Stop loss reached");
  expect(desk.buy).toHaveBeenCalledTimes(2);
});
it("rebuilds the target from pricing drag, overshoot and unused risk", () => {
  for (const budget of [0, 2, 5, 10, 15]) {
    const { root: s, baseline } = research({ ...initial, budget }, table);
    expect(s.chance * 210 + s.excess + s.residual).toBeCloseTo(70 + s.mean, 8);
    expect(s.chance).toBeLessThanOrEqual(1 / 3);
    expect(s.mean).toBeGreaterThanOrEqual(-0.7 * budget - 1e-8);
    expect(s.chance).toBeGreaterThanOrEqual(
      (baseline?.result.chance || 0) - 1e-10,
    );
    if (!budget) expect(s.pick).toBeUndefined();
  }
});
it("agrees with exhaustive four-tick enumeration", () => {
  const c = { ...initial, turns: 4 },
    f = planner(c, table);
  let hits = 0,
    net = 0;
  for (let i = 0; i < 10000; i++) {
    const s = replay(c, f, Array.from(String(i).padStart(4, "0"), Number));
    hits += +s.hit;
    net += s.net;
    expect(s.net).toBeGreaterThanOrEqual(-c.risk);
  }
  expect(f(0, 4).chance).toBeCloseTo(hits / 10000, 9);
  expect(f(0, 4).mean).toBeCloseTo(net / 10000, 8);
});
it("keeps the stake flat after losses and changes coverage near target", () => {
  expect(r.root.pick?.code).toBe("U2");
  expect(r.policy(131, 7).pick?.code).toBe("U7");
  expect(r.policy(-35, 7).pick?.cost).toBe(35);
  expect(r.policy(-70, 6).pick).toBeUndefined();
  expect(r.policy(140, 5).pick).toBeUndefined();
  expect(quoteInput("O0", "R_10", 35).barrier).toBe("0");
  expect(table.every((t) => edge(t) < 0)).toBe(true);
  expect(
    planner(initial, [{ ...table[0], gross: 500 }])(0, 8).pick,
  ).toBeUndefined();
});
it("reports 500000 seeded digits in nonoverlapping sessions", () => {
  const rng = sample(),
    d = Array.from({ length: 500000 }, rng);
  const run = summarize(initial, r.policy, d),
    fixed = summarize(initial, planner(initial, [r.baseline!.t]), d);
  console.log({ run, fixed });
  expect(run.hits / run.count).toBeCloseTo(r.root.chance, 2);
  expect(run.sum).toBeLessThan(0);
  expect(run.worst).toBe(-70);
});
it.each(["Net Burst P&L", "Net Round P&L", "Net P&L", "Net Ticket P&L"])(
  "audits %s chronologically",
  (h) => {
    const a = audit(
      "Timestamp,Note," +
        h +
        '\n2026-10-03,"c,d",-0.20\n2026-10-01,a,-0.35\n2026-10-02,b,1.00',
    );
    expect([a.draw, a.net, a.n]).toEqual([35, 45, 3]);
  },
);
function make() {
  const desk = {
    live: true,
    accountId: "test",
    quote: vi.fn(async () => ({ id: "fresh", ask: 0.35, payout: 1.66 })),
    buy: vi.fn(async () => 42),
    contractSnapshot: vi.fn(async () => ({
      contract_id: 42,
      is_sold: 1,
      profit: -0.35,
    })),
  };
  const io: RoundIO = {
    desk,
    guard: () => ({ kind: "demo", balance: 10, usd: true, id: "test" }),
    active: () => true,
    report: vi.fn(),
    append: vi.fn(),
    pending: vi.fn(),
    sleep: async () => {},
  };
  return { io, desk, run: () => execute(initial, "R_10", r.policy, io) };
}
it("settles one ticket before the next and caps the sprint", async () => {
  const { run, desk, io } = make();
  expect(await run()).toContain("Loss budget");
  expect(desk.buy).toHaveBeenCalledTimes(2);
  expect(io.append).toHaveBeenCalledTimes(2);
  expect(desk.contractSnapshot.mock.invocationCallOrder[0]).toBeLessThan(
    desk.buy.mock.invocationCallOrder[1],
  );
});
it("blocks unapproved real accounts, changed payouts and cancellation during refresh", async () => {
  const { io, run, desk } = make();
  const guard = io.guard;
  io.guard = () => ({ ...guard(), kind: "real" });
  await expect(run()).rejects.toThrow();
  io.guard = guard;
  desk.quote.mockResolvedValueOnce({ id: "other", ask: 0.35, payout: 1.65 });
  await expect(run()).rejects.toThrow();
  desk.quote.mockImplementationOnce(async () => {
    io.active = () => false;
    return { id: "other", ask: 0.35, payout: 1.66 };
  });
  await expect(run()).rejects.toThrow();
  expect(desk.buy).not.toHaveBeenCalled();
});
it("requires matching account, mode and stake for real trades, including after a refresh", async () => {
  const { io, run, desk } = make();
  let kind = "real";
  io.guard = () => ({ kind, id: "test", balance: 10, usd: true });
  const approval = { accountId: "test", maxStake: 35, single: false };
  for (const changed of [
    { accountId: "other" },
    { single: true },
    { maxStake: 100 },
  ]) {
    io.realApproval = { ...approval, ...changed };
    await expect(run()).rejects.toThrow(/confirmation/);
  }
  io.realApproval = approval;
  desk.quote.mockImplementationOnce(async () => {
    kind = "demo";
    return { id: "new", ask: 0.35, payout: 1.66 };
  });
  await expect(run()).rejects.toThrow();
  expect(desk.buy).not.toHaveBeenCalled();
});
it("marks confirmed real rows and stops a real run at the session limit", async () => {
  const { io, run, desk } = make();
  io.guard = () => ({ kind: "real", id: "test", balance: 10, usd: true });
  io.realApproval = { accountId: "test", maxStake: 35, single: false };
  expect(await run()).toContain("Stop loss reached");
  expect(desk.buy).toHaveBeenCalledTimes(2);
  expect(io.append).toHaveBeenCalledWith(
    expect.objectContaining({ source: "Real", net: -35 }),
  );
});
it("stops a confirmed single real trade at settlement and never retries an uncertain buy", async () => {
  const { io, desk } = make();
  io.guard = () => ({ kind: "real", id: "test", balance: 10, usd: true });
  io.realApproval = { accountId: "test", maxStake: 35, single: true };
  const step = () => execute(initial, "R_10", r.policy, io, [], true);
  expect(await step()).toContain("One trade settled");
  expect(desk.buy).toHaveBeenCalledTimes(1);
  desk.buy.mockRejectedValueOnce(Error("Timeout"));
  await expect(step()).rejects.toThrow(/Timeout/);
  expect(desk.buy).toHaveBeenCalledTimes(2);
  expect(vi.mocked(io.pending).mock.calls.at(-1)?.[0]).toContain("unconfirmed");
});
it("retains the lock and never retries uncertain submissions", async () => {
  const { io, desk, run } = make();
  desk.buy.mockRejectedValueOnce(Error("Timeout"));
  await expect(run()).rejects.toThrow();
  expect(desk.buy).toHaveBeenCalledTimes(1);
  expect(io.pending).not.toHaveBeenCalledWith(null);
});
