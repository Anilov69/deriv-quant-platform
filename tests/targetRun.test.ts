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
} from "@/utils/targetMath";
import { execute, type RoundIO, sample, summarize } from "@/utils/targetRun";
const table = example(35),
  r = research(initial, table);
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
it("blocks real accounts, changed payouts and cancellation during refresh", async () => {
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
it("retains the lock and never retries uncertain submissions", async () => {
  const { io, desk, run } = make();
  desk.buy.mockRejectedValueOnce(Error("Timeout"));
  await expect(run()).rejects.toThrow();
  expect(desk.buy).toHaveBeenCalledTimes(1);
  expect(io.pending).not.toHaveBeenCalledWith(null);
});
