import { expect, it, vi } from "vitest";
import {
  model,
  run,
  type IO,
  type Config,
  type Row,
} from "../src/utils/threePlus";
import type { QuoteRequest } from "../src/deriv";

function make(real = false) {
  const c: Config = {
    symbol: "R_100",
    account: "A",
    kind: real ? "real" : "demo",
    mode: 0,
    sl: 312,
    tp: 200,
    rounds: 5,
  };
  let n = 0;
  const rows: Row[] = [];
  const funds = {
    account: { id: "A", kind: c.kind, currency: "USD", label: "account" },
    balance: 10,
    currency: "USD",
  };
  const quotes = [
    { id: "u", ask: 0.6, payout: 1.9 },
    { id: "o", ask: 0.35, payout: 3.32 },
  ];
  const buy = vi.fn(async (id: string, ask: number) => ++n);
  const quoteBundle = vi.fn(async (inputs: QuoteRequest[]) => quotes);
  const contractSnapshot = vi.fn(async (id: number) => ({
    contract_id: id,
    is_sold: 1,
    profit: id % 2 ? -0.6 : -0.35,
    exit_spot_time: 100,
    exit_spot: 1.24,
  }));
  const save = vi.fn();
  const approve = vi.fn((_message: string) => true);
  const io: IO = {
    desk: { accountId: "A", live: true, buy, quoteBundle, contractSnapshot },
    active: () => true,
    guard: () => funds,
    approve,
    report: vi.fn(),
    save,
    append: (r) => rows.push(r),
    sleep: async () => {},
  };
  return {
    io,
    c,
    rows,
    save,
    buy,
    quoteBundle,
    quotes,
    contractSnapshot,
    approve,
    funds,
  };
}
it("reproduces both illustrative payoffs", () => {
  expect(model(0).net).toEqual([95, 95, 95, -95, -95, -95, -95, -95, -95, 237]);
  expect(model(1).net).toEqual([
    105, 105, 105, -104, -104, -104, -104, -104, -104, 257,
  ]);
});
it("prices both legs and protects remaining loss budget", async () => {
  const { io, c, rows, buy, quoteBundle, save } = make();
  expect(await run(c, io)).toMatch(/protected/);
  expect(quoteBundle.mock.calls[0][0]).toEqual(
    [
      ["DIGITUNDER", "3", 0.6],
      ["DIGITOVER", "8", 0.35],
    ].map(([contract, barrier, stake]) => ({
      symbol: "R_100",
      contract,
      barrier,
      stake,
      currency: "USD",
      duration: 1,
      durationUnit: "t",
    })),
  );
  expect(rows.map((r) => r.net)).toEqual([-95, -95, -95]);
  expect(buy).toHaveBeenCalledTimes(6);
  expect(save).toHaveBeenLastCalledWith(null);
});
it("uses settled profit to stop at TP", async () => {
  const { io, c, contractSnapshot, buy } = make();
  contractSnapshot.mockResolvedValueOnce({
    contract_id: 1,
    is_sold: 1,
    profit: 1.3,
    exit_spot_time: 100,
    exit_spot: 1.22,
  });
  expect(await run({ ...c, tp: 90 }, io)).toMatch(/Take profit/);
  expect(buy).toHaveBeenCalledTimes(2);
});
it("confirms the account, stakes and run before purchasing real contracts", async () => {
  const { io, c, approve, buy, quoteBundle } = make(true);
  approve.mockReturnValue(false);
  expect(await run(c, io)).toMatch(/cancelled/);
  expect(approve.mock.calls[0]).toEqual([
    expect.stringContaining("REAL MONEY · A · R_100"),
  ]);
  expect(quoteBundle).toHaveBeenCalledTimes(1);
  expect(buy).not.toHaveBeenCalled();
});
it("reprices real orders and stops on deterioration", async () => {
  const { io, c, quotes, buy, approve } = make(true);
  approve.mockImplementation(() => {
    quotes[0].payout = 1.85;
    return true;
  });
  expect(await run(c, io)).toMatch(/Payout/);
  expect(buy).not.toHaveBeenCalled();
});
it("halts real automation on unequal exit timestamps", async () => {
  const { io, c, contractSnapshot, buy, rows } = make(true);
  contractSnapshot.mockResolvedValueOnce({
    contract_id: 1,
    is_sold: 1,
    profit: -0.6,
    exit_spot_time: 102,
    exit_spot: 1.24,
  });
  expect(await run(c, io)).toMatch(/Different exit times/);
  expect(rows[0].net).toBe(-95);
  expect(buy).toHaveBeenCalledTimes(2);
});
it("settles the other leg on one uncertain purchase and never retries", async () => {
  const { io, c, buy, contractSnapshot, rows, save } = make();
  buy.mockRejectedValueOnce(Error("unknown"));
  contractSnapshot.mockResolvedValue({
    contract_id: 1,
    is_sold: 1,
    profit: -0.35,
    exit_spot_time: 100,
    exit_spot: 1.23,
  });
  expect(await run(c, io)).toMatch(/Incomplete/);
  expect(rows[0].net).toBeNull();
  expect(rows[0].legs[1].net).toBe(-35);
  expect(save).not.toHaveBeenCalledWith(null);
  expect(buy).toHaveBeenCalledTimes(2);
});
it("leaves unresolved IDs for review", async () => {
  const { io, c, contractSnapshot, save } = make();
  contractSnapshot.mockRejectedValueOnce(Error());
  expect(await run(c, io)).toMatch(/Incomplete/);
  expect(save).toHaveBeenLastCalledWith(expect.stringContaining("#1"));
});
it("prevents reusing one purchase ID for both legs", async () => {
  const { io, c, buy } = make();
  buy.mockResolvedValue(4);
  expect(await run(c, io)).toMatch(/Incomplete/);
});
it.each([
  "balance",
  "kind",
  "id",
  "currency",
  "socket",
  "stop",
  "marker",
  "quotes",
  "ask",
  "budget",
  "rounds",
])("blocks unsafe buy for %s", async (reason) => {
  const { io, c, funds, quotes, buy } = make();
  switch (reason) {
    case "balance":
      funds.balance = 0.94;
      break;
    case "kind":
      funds.account.kind = "real";
      break;
    case "id":
      funds.account.id = "B";
      break;
    case "currency":
      funds.currency = "EUR";
      break;
    case "socket":
      io.desk = { ...io.desk, live: false };
      break;
    case "stop":
      io.active = () => false;
      break;
    case "marker":
      io.save = () => {
        throw Error();
      };
      break;
    case "quotes":
      quotes[1].id = "u";
      break;
    case "ask":
      quotes[0].ask = 0.61;
      break;
    case "budget":
      c.sl = 94;
      break;
    case "rounds":
      c.rounds = 21;
  }
  await expect(run(c, io)).rejects.toThrow();
  expect(buy).not.toHaveBeenCalled();
});
it("follows both open contracts after stop", async () => {
  const { io, c, buy, rows } = make();
  io.active = () => buy.mock.calls.length === 0;
  expect(await run(c, io)).toMatch(/Stopped after/);
  expect(rows[0].net).toBe(-95);
  expect(buy).toHaveBeenCalledTimes(2);
});
it("honors the exact requested round count", async () => {
  const { io, c, buy } = make();
  expect(await run({ ...c, rounds: 2 }, io)).toMatch(/Round limit/);
  expect(buy).toHaveBeenCalledTimes(4);
});

it.each([2, 3, 4])("Twin Cover settles both tails for width %i", async (m) => {
  const { io, c, quotes, quoteBundle, contractSnapshot, rows, buy } = make();
  const b = model(m, 50);
  expect(b.hits).toBe(2 * m);
  expect(b.net.map((n) => n > 0)).toEqual(
    Array.from({ length: 10 }, (_, d) => d < m || d > 9 - m),
  );
  quotes.forEach((q, i) => {
    q.ask = 0.5;
    q.payout = b.legs[i].gross / 100;
  });
  contractSnapshot.mockImplementation(async (id) => ({
    contract_id: id,
    is_sold: 1,
    profit: id % 2 ? quotes[0].payout - 0.5 : -0.5,
    exit_spot_time: 110,
    exit_spot: 1.1,
  }));
  await run({ ...c, mode: m, stake: 50, rounds: 1 }, io);
  expect(
    quoteBundle.mock.calls[0][0].map((q) => [q.contract, q.barrier, q.stake]),
  ).toEqual([
    ["DIGITUNDER", String(m), 0.5],
    ["DIGITOVER", String(9 - m), 0.5],
  ]);
  expect(rows[0].net).toBe(b.net[0]);
  expect(buy).toHaveBeenCalledTimes(2);
});
it("Twin Cover only authorizes real runs with the correct pair and amount", async () => {
  const { io, c, quotes, approve, buy } = make(true);
  quotes.forEach((q) => {
    q.ask = 0.35;
    q.payout = 1.1;
  });
  approve.mockReturnValue(false);
  await run({ ...c, mode: 3, stake: 35 }, io);
  expect(approve.mock.calls[0][0]).toContain("Under 3 $0.35 + Over 6 $0.35");
  expect(buy).not.toHaveBeenCalled();
});
it("Twin Cover rejects poor pricing and invalid stakes", async () => {
  const { io, c, quotes, buy } = make();
  quotes.forEach((q) => {
    q.ask = 0.35;
    q.payout = 1.04;
  });
  expect(await run({ ...c, mode: 3 }, io)).toMatch(/Skipped/);
  for (const stake of [34, 35.5, 10001, NaN])
    await expect(run({ ...c, mode: 3, stake }, io)).rejects.toThrow();
  expect(buy).not.toHaveBeenCalled();
});
it("Twin Cover reserves both stakes before each auto round", async () => {
  const { io, c, quotes, buy, contractSnapshot, rows } = make();
  quotes.forEach((q) => {
    q.ask = 0.35;
    q.payout = 1.1;
  });
  contractSnapshot.mockImplementation(async (id) => ({
    contract_id: id,
    is_sold: 1,
    profit: -0.35,
    exit_spot_time: 110,
    exit_spot: 1.14,
  }));
  expect(await run({ ...c, mode: 3, sl: 155 }, io)).toMatch(/protected/);
  expect(buy).toHaveBeenCalledTimes(4);
  expect(rows.map((r) => r.net)).toEqual([-70, -70]);
});
