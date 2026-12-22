import { describe, it, expect } from "vitest";
import {
  distribution,
  entryBlock,
  interval,
  nextRoll,
  parseMoney,
  path,
  priceBlock,
  replaySniper,
  sampleDigits,
  type StudyConfig,
} from "@/utils/paroliStudy";
const c: StudyConfig = {
  tier: "40",
  base: 35,
  reserve: 25,
  cost: 4,
  threshold: 6,
  direction: "both",
  target: 250,
};
const r = 85 / 35;
describe("Protected roll", () => {
  it("matches exhaustive enumeration of the 1000 possible three-digit paths", () => {
    const example = path("Protect", [true, true, true], r, c);
    let profit = 0,
      positive = 0;
    for (let i = 0; i < 1000; i++) {
      const wins = Array.from(String(i).padStart(3, "0"), (d) => Number(d) > 5);
      const { net } = path("Protect", wins, r, c);
      profit += net;
      positive += Number(net > 0);
    }
    const model = distribution(example.trace, c.tier);
    expect(model.mean).toBeCloseTo(profit / 1000, 9);
    expect(model.positive).toBeCloseTo(positive / 1000, 9);
    expect(model.sweep).toBeCloseTo(0.064, 9);
    expect(model.mean).toBeCloseTo(-1.752, 8);
  });
  it("reserves the principal and rounds protected profit up", () => {
    expect(nextRoll(50, 85, 250, 25, r).stake).toBe(37);
    expect(path("Protect", [true, false], r, c).net).toBe(13);
    expect(path("Full roll", [true, false], r, c).net).toBe(-35);
    expect(path("Bank", [true, false], r, c).net).toBe(50);
  });
  it("banks at target, below minimum, and sizes down for the last few cents", () => {
    expect(nextRoll(50, 85, 50, 25, r).stake).toBe(0);
    expect(nextRoll(46, 81, 200, 25, r).stake).toBe(0);
    expect(nextRoll(130, 200, 131, 25, r).stake).toBe(35);
    expect(nextRoll(130, 200, 189, 25, 2).stake).toBe(59);
    expect(
      path("Protect", [true, true, true], r, { ...c, target: 48 }).trace,
    ).toHaveLength(1);
  });
  it("preserves the reserve for every cent and all three stages", () => {
    let bad = 0;
    for (let net = 1; net < 1000; net++)
      for (const hold of [10, 25, 50, 75]) {
        const a = nextRoll(net, net + 35, 3000, hold, r);
        if (
          net - a.stake < Math.ceil((hold * net) / 100) ||
          a.stake < 0 ||
          (a.stake > 0 && a.stake < 35)
        )
          bad++;
      }
    expect(bad).toBe(0);
    for (let mask = 0; mask < 8; mask++) {
      const wins = [1, 2, 4].map((n) => !!(n & mask));
      const roll = path("Protect", wins, r, c);
      expect(roll.net).toBeGreaterThanOrEqual(wins[0] ? 13 : -35);
    }
  });
  it("validates amounts, exact boundary quotes and session limits", () => {
    expect(parseMoney("0,35")).toBe(35);
    for (const a of ["", "-1", "0", "1.111", "Infinity", "1e3"])
      expect(parseMoney(a)).toBeNull();
    expect(entryBlock(-36, 35, 70, 250, 2, 8)).toContain("$0.34");
    expect(entryBlock(-35, 35, 70, 250, 2, 8)).toBe("");
    expect(entryBlock(250, 35, 70, 250, 2, 8)).toContain("Take profit");
    expect(entryBlock(0, 35, 70, 250, 8, 8)).toContain("Burst limit");
    expect(priceBlock(35, 84, "40", 4)).toBe("");
    expect(priceBlock(35, 83, "40", 4)).toContain("exceeds");
    expect(priceBlock(35, NaN, "40", 4)).toContain("Invalid");
  });
});
describe("Matched entry study", () => {
  const rates = { over: r, under: r };
  it("does not overlap outcomes or cross the split", () => {
    const run = replaySniper(Array(180).fill(0), rates, c);
    expect(run.early.count).toBe(10);
    expect(run.late.count).toBe(30);
    expect(run.late.strategies.Bank.net).toBe(-1050);
    expect(run.late.strategies.Protect.draw).toBe(1050);
  });
  it("never looks ahead for the direction, and honors price and side filters", () => {
    const digits = Array(180).fill(0);
    digits[60] = 9;
    const run = replaySniper(digits, rates, c);
    expect(run.early.bySide.over.hits).toBe(1);
    expect(
      run.early.strategies.Protect.net - run.early.strategies["Full roll"].net,
    ).toBe(48);
    expect(
      replaySniper(digits, rates, { ...c, direction: "under" }).late.count,
    ).toBe(0);
    expect(replaySniper(digits, rates, { ...c, cost: 0 }).late.count).toBe(0);
  });
  it("uses a deterministic simulation and meaningful sample ranges", () => {
    expect(interval(50, 100)[0]).toBeCloseTo(0.4038, 3);
    expect(interval(0, 0)).toEqual([0, 1]);
    const sim = replaySniper(sampleDigits(), rates, c);
    expect(sim.late.count).toBeGreaterThan(0);
    expect(sim).toEqual(replaySniper(sampleDigits(), rates, c));
    console.log("Synthetic example", JSON.stringify(sim.late));
  });
});
