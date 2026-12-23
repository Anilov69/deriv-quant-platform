import { expect, it, describe, vi } from "vitest";
import {
  capture,
  parseIdea,
  preset,
  explainResults,
  codes,
  digits,
  example,
  evaluate,
  hundredths,
  original,
  proposal,
  search,
  wins,
  type Offer,
} from "@/utils/genesis";
const goal = { unit: 35, pins: 7, loss: 105, profit: 70, hits: 3, ratio: 150 };
const full = example(35, true).offers;
describe("Genesis payoff design", () => {
  it("uses complementary outcomes including ties and zero", () => {
    expect(new Set(codes).size).toBe(40);
    for (const d of digits) {
      expect(wins("EVEN", d)).toBe(d % 2 === 0);
      expect(wins("ODD", d)).toBe(d % 2 === 1);
      for (const k of digits) {
        expect(wins("M" + k, d)).toBe(d === k);
        expect(wins("D" + k, d)).toBe(d !== k);
        if (k > 0) expect(wins("U" + k, d)).toBe(d < k);
        if (k < 9) expect(wins("O" + k, d)).toBe(d > k);
      }
    }
  });
  it("reproduces three Matches and compares a separately priced Under 3", () => {
    const b = original(full, 35)!;
    expect(b.net).toEqual([
      207, 207, 207, -105, -105, -105, -105, -105, -105, -105,
    ]);
    expect(b).toMatchObject({ sum: -114, cost: 105, loss: 105, hits: 3 });
    const same = evaluate(
      full.filter((x) => x.code === "U3" && x.cost === 105),
    );
    expect(same).toMatchObject({
      sum: -54,
      cost: 105,
      loss: 105,
      hits: 3,
      minWin: 227,
    });
    expect(same.net.map((x, i) => x - b.net[i])).toEqual([
      20, 20, 20, 0, 0, 0, 0, 0, 0, 0,
    ]);
    expect(original([full[0]], 35)).toBeNull();
  });
  it("counts all 1-4 unit baskets and finds cheapest pinned coverage", () => {
    const r = search(full, goal);
    expect(r.count).toBe(120 + 780 * 6 + 9880 * 4 + 91390);
    expect(r.best).toMatchObject({
      cost: 35,
      minWin: 75,
      loss: 35,
      legs: [{ code: "U3" }],
    });
    expect(search(example(35, false).offers, goal).count).toBe(
      40 + 780 + 9880 + 91390,
    );
    expect(search(full, { ...goal, profit: 207 }).best?.cost).toBe(105);
  });
  it("rejects a 60% target with 1:1 reward and reports the best ratio at 60%", () => {
    const r = search(full, {
      ...goal,
      pins: 0,
      profit: 1,
      hits: 6,
      ratio: 100,
    });
    expect(r.matched).toBe(0);
    expect(r.best).toBeNull();
    expect(r.covered).toBeGreaterThan(0);
    expect(r.frontier[6]!.minWin).toBeLessThan(r.frontier[6]!.loss);
  });
  it("checks exact ratio, pins, overlap and zero returns", () => {
    const one = [{ code: "EVEN", cost: 35, gross: 68 }];
    const g = { ...goal, pins: 1, profit: 33, ratio: 94, loss: 35 };
    expect(search(one, g).matched).toBe(1);
    expect(search(one, { ...g, ratio: 95 }).matched).toBe(0);
    expect(search(one, { ...g, pins: 2 }).matched).toBe(0);
    expect(search(one, { ...g, loss: 34 }).matched).toBe(0);
    const flat = evaluate([
      { code: "M0", cost: 35, gross: 70 },
      { code: "U3", cost: 35, gross: 70 },
    ]);
    expect(flat.hits).toBe(1);
    expect(flat.net.slice(0, 4)).toEqual([70, 0, 0, -70]);
  });
  it("agrees with a powerset oracle for different objectives on a small book", () => {
    const small = full.filter(
      (o) => ["M0", "M1", "EVEN", "O5", "U3"].includes(o.code) && o.cost <= 70,
    );
    const all: ReturnType<typeof evaluate>[] = [];
    for (let mask = 1; mask < 2 ** small.length; mask++) {
      const group = small.filter((_, i) => mask & (1 << i));
      if (
        new Set(group.map((o) => o.code)).size !== group.length ||
        group.reduce((v, o) => v + o.cost, 0) > 140
      )
        continue;
      all.push(evaluate(group));
    }
    for (const pins of [0, 1, 7, 15])
      for (const ratio of [0, 55, 140])
        for (const hits of [1, 3, 6]) {
          const g = { ...goal, hits, pins, ratio, profit: 5 };
          const valid = all.filter(
            (b) =>
              b.hits >= hits &&
              b.minWin >= 5 &&
              b.loss <= 105 &&
              b.minWin * 100 >= b.loss * ratio &&
              b.net.every((x, i) => !(pins & (1 << i)) || x > 0),
          );
          const r = search(small, g);
          expect(r.count).toBe(all.length);
          expect(r.matched).toBe(valid.length);
          if (valid.length) {
            expect(r.best!.cost).toBe(Math.min(...valid.map((b) => b.cost)));
            expect(r.broadest!.hits).toBe(
              Math.max(...valid.map((b) => b.hits)),
            );
            expect(r.highestMean!.sum).toBe(
              Math.max(...valid.map((b) => b.sum)),
            );
          } else expect(r.best).toBeNull();
        }
  });
  it("rejects malformed rates, unknown codes and duplicate sizes", () => {
    expect(hundredths("0,35")).toBe(35);
    for (const x of ["0.351", "-1", "1e2", "", "NaN"])
      expect(hundredths(x)).toBe(-1);
    for (const row of [
      { ...full[0], gross: NaN },
      { ...full[0], cost: 36 },
      { ...full[0], code: "ODD0" },
      full[0],
    ])
      expect(() => search([row, full[0]], goal)).toThrow();
    expect(() => search(full, { ...goal, unit: 0 })).toThrow();
  });
  it("requests actual one-tick sizes and omits bad prices without filling from examples", async () => {
    expect(proposal("ODD", "R_10", 105)).toEqual({
      contract: "DIGITODD",
      duration: 1,
      durationUnit: "t",
      stake: 1.05,
      currency: "USD",
      symbol: "R_10",
    });
    expect(proposal("O4", "R_10", 35)).toMatchObject({
      contract: "DIGITOVER",
      barrier: "4",
    });
    const got: Offer[] = [];
    let i = 0;
    const book = await capture(
      "R_10",
      35,
      true,
      async (r) => {
        const o = full[i++];
        expect(r.stake).toBe(o.cost / 100);
        if (i === 5) throw Error("Not offered");
        if (i === 6) return { id: "bad", ask: 7, payout: 8 };
        got.push(o);
        return { id: String(i), ask: r.stake, payout: o.gross / 100 };
      },
      () => true,
      () => {},
    );
    expect(book.offers).toEqual(got);
    expect(book.missing).toEqual(["M4 ×1", "M5 ×1"]);
    expect(book.offers).toHaveLength(118);
    expect(book.offers[0]).not.toHaveProperty("id");
  });
  it("discards the scan if the active account changes mid-response", async () => {
    let active = true;
    const quote = vi.fn(async () => {
      active = false;
      return { id: "1", ask: 0.35, payout: 3 };
    });
    await expect(
      capture(
        "R_10",
        35,
        false,
        quote,
        () => active,
        () => {},
      ),
    ).rejects.toThrow("cancelled");
    expect(quote).toHaveBeenCalledTimes(1);
  });
});

describe("Genesis automatic mode", () => {
  const all = example(35, true).offers;
  it("selects automatically without requiring any inputs", () => {
    const picks = [0, 1, 2, 3].map((n) => {
      const idea = preset(n);
      return search(all, idea.goal)[idea.rank]!;
    });
    expect(picks.map((b) => b.hits)).toEqual([4, 9, 1, 3]);
    expect(picks[0].minWin).toBeGreaterThanOrEqual(picks[0].loss);
    expect(picks[3].net.slice(0, 3)).toEqual([227, 227, 227]);
    expect(picks.every((b) => b.sum < 0 && b.cost <= 105)).toBe(true);
    expect(explainResults(picks[0])).toEqual([
      { net: 48, ds: [0, 1, 2, 3] },
      { net: -35, ds: [4, 5, 6, 7, 8, 9] },
    ]);
  });
  it.each([
    "Win 40% of the time, risk $1",
    "win 4 out of 10 and spend $1",
    "Risk $1.00, win 4/10",
  ])("reads %s", (input) => {
    expect(parseIdea(input)).toMatchObject({
      goal: { unit: 35, hits: 4, loss: 100, maxSpend: 100 },
    });
  });
  it("translates a minimum win separately from a win rate", () => {
    expect(parseIdea("I want to risk $1 and make $0.50")).toMatchObject({
      goal: { loss: 100, profit: 50 },
    });
    expect(parseIdea("win 50% and profit $0.70")).toMatchObject({
      goal: { hits: 5, profit: 70 },
    });
  });
  it.each([
    "",
    "45%",
    "risk $0.34",
    "risk $1.41",
    "win 110%",
    "win 40% only odd digits",
    "risk $1 or $2",
    "risk $1 and spend $2",
    "earn $0.001",
    "risk $1 and trade automatically",
  ])("does not silently ignore goals in %s", (input) => {
    expect(typeof parseIdea(input)).toBe("string");
  });
  it("previews independent price batches without fetching more than 120 proposals", async () => {
    const steps: Offer[][] = [];
    let calls = 0;
    const book = await capture(
      "R_100",
      35,
      true,
      async (r) => ({ id: String(++calls), ask: r.stake, payout: r.stake * 2 }),
      () => true,
      () => {},
      (p) => steps.push(p.offers),
    );
    expect(steps.map((s) => s.length)).toEqual([40, 80]);
    expect(book.offers).toHaveLength(120);
    expect(calls).toBe(120);
  });
});
