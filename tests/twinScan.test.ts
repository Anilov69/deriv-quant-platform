import { it, expect, vi } from "vitest";
import { compare, percent, grade } from "../src/utils/twinScan";
import { run, type IO, type Config, type Row } from "../src/utils/threePlus";
import type { QuoteRequest } from "../src/deriv";
function setup(real = false, winSecond = false) {
  const cfg: Config = {
    mode: 3,
    symbol: "R_100",
    account: "X",
    kind: real ? "real" : "demo",
    sl: 500,
    tp: 500,
    rounds: 4,
    stake: 35,
    martingale: true,
  };
  let id = 0;
  const stakes: number[] = [],
    rows: Row[] = [];
  const buy = vi.fn(async (_: string, n: number) => {
    stakes.push(n);
    return ++id;
  });
  const quoteBundle = vi.fn(async (req: QuoteRequest[]) =>
    req.map(({ stake, symbol }, i) => ({
      id: String(i + 1),
      ask: stake,
      payout: ((symbol === "R_100" ? 1.09 : 1.1) * stake) / 0.35,
    })),
  );
  const funds = {
    balance: 100,
    account: { kind: cfg.kind, id: "X", currency: "USD", label: "test" },
    currency: "USD",
  };
  const approve = vi.fn((_s: string) => true);
  const io: IO = {
    desk: {
      accountId: "X",
      live: true,
      buy,
      quoteBundle,
      contractSnapshot: async (id: number) => ({
        is_sold: 1,
        contract_id: id,
        profit: winSecond && id === 3 ? 1.48 : -stakes[id - 1],
        exit_spot_time: 555,
        exit_spot: 1.15,
      }),
    },
    active: () => true,
    guard: () => funds,
    approve,
    save: vi.fn(),
    report: vi.fn(),
    append: (r) => rows.push(r),
    sleep: async () => {},
  };
  const scan = () =>
    compare(
      io.desk,
      ["R_100", "1HZ75V"],
      "R_100",
      3,
      35,
      io.active,
      io.report,
      io.sleep,
    );
  return { cfg, io, buy, quoteBundle, rows, stakes, approve, funds, scan };
}
it("compares base prices without buying", async () => {
  const { scan, buy } = setup();
  const r = await scan();
  expect(r.best?.symbol).toBe("1HZ75V");
  expect(percent(r.best!.basket)).toBeCloseTo(-5.714);
  expect(grade(r.best!.basket)).toBe("High cost");
  expect(buy).not.toHaveBeenCalled();
});
it("keeps missing markets out of rankings", async () => {
  const { scan, quoteBundle } = setup();
  quoteBundle.mockRejectedValueOnce(Error("unavailable"));
  const r = await scan();
  expect(r.missing).toEqual(["1HZ75V"]);
  expect(r.best?.symbol).toBe("R_100");
});
it("halts on rate limit", async () => {
  const { scan, quoteBundle } = setup();
  quoteBundle.mockRejectedValueOnce(Error("RateLimit"));
  await expect(scan()).rejects.toThrow(/paused/);
  expect(quoteBundle).toHaveBeenCalledTimes(1);
});
it("rejects a lower repriced demo pair", async () => {
  const { cfg, io, buy } = setup();
  await run({ ...cfg, demoFloor: [110, 110] }, io);
  expect(buy).not.toHaveBeenCalled();
});
it("doubles only once then stops on a second loss", async () => {
  const { io, cfg, stakes, rows } = setup();
  expect(await run(cfg, io)).toMatch(/consecutive/);
  expect(stakes).toEqual([0.35, 0.35, 0.7, 0.7]);
  expect(rows.map((r) => r.net)).toEqual([-70, -140]);
});
it("resets after winning a doubled round", async () => {
  const { io, cfg, stakes } = setup(false, true);
  await run({ ...cfg, rounds: 3 }, io);
  expect(stakes).toEqual([0.35, 0.35, 0.7, 0.7, 0.35, 0.35]);
});
it("stops before doubling through the loss budget", async () => {
  const { io, cfg, stakes } = setup();
  expect(await run({ ...cfg, sl: 209 }, io)).toMatch(/protected/);
  expect(stakes).toHaveLength(2);
});
it("checks the full doubled balance", async () => {
  const { io, cfg, stakes, funds } = setup();
  funds.balance = 1.39;
  await expect(run(cfg, io)).rejects.toThrow(/balance/);
  expect(stakes).toHaveLength(2);
});
it("reviews real exposure before any orders", async () => {
  const { io, cfg, buy, approve } = setup(true);
  approve.mockReturnValue(false);
  await run(cfg, io);
  const msg = approve.mock.calls[0][0];
  expect(msg).toContain("MARTINGALE ON");
  expect(msg).toContain("$1.40");
  expect(msg).toContain("Maximum total spend $4.20");
  expect(buy).not.toHaveBeenCalled();
});
it("respects the approved doubled floor", async () => {
  const { io, cfg, quoteBundle, stakes } = setup(true);
  const original = quoteBundle.getMockImplementation()!;
  quoteBundle.mockImplementation(async (q) =>
    (await original(q)).map((o) => ({
      ...o,
      payout: stakes.length ? 2.16 : o.payout,
    })),
  );
  expect(await run(cfg, io)).toMatch(/Payout/);
  expect(stakes).toHaveLength(2);
});
it("does not double by default", async () => {
  const { io, cfg, stakes } = setup();
  await run({ ...cfg, martingale: undefined }, io);
  expect(stakes).toEqual(Array(8).fill(0.35));
});
