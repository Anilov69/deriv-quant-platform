import { describe, expect, it } from "vitest";
import {
  amount,
  lossCheck,
  checkTerms,
  pays,
  evidence,
  lowerBound,
  assess,
  follow,
  score,
  type Trial,
  type Terms,
} from "@/utils/quantCheck";
import type { QuantTradePlan } from "@/utils/quantEngineMath";

const plan = {
  contract: "CALL",
  barrier: null,
  unit: "t",
  duration: 2,
  pRealized: 0.8,
  symbol: "1HZ75V",
} as QuantTradePlan;
const quote = { id: "sample", ask: 0.35, payout: 0.7 };
const tick = (epoch: number, price = 100 + epoch / 100) => ({
  epoch,
  quote: price,
});
const tape = Array.from({ length: 270 }, (_, i) => tick(i + 1));
const band = { ...plan, barrier: "+1.00", barrier2: "-1.00" };
const trial = (): Trial => ({
  plan,
  quote,
  ev: 4,
  raw: 60,
  p: 0.52,
  gate: 6,
  step: 1,
  last: 1,
  signalTime: 1000,
});

describe("Quant Desk risk checks", () => {
  it("accepts decimal cents without silently rounding malformed values", () => {
    expect(amount("0,45")).toBe(0.45);
    expect(amount(".35")).toBe(0.35);
    for (const s of ["-1", "1.009", "1e2", "", "NaN", "Infinity"])
      expect(amount(s)).toBe(0);
  });
  it("allows the last affordable stake and rejects one cent over budget", () => {
    expect(lossCheck(-1.75, 0.35, 2.1, 3, 5, 8)).toBe("");
    expect(lossCheck(-1.76, 0.35, 2.1, 3, 5, 8)).toContain("$0.34");
    expect(lossCheck(3, 0.35, 2.1, 3, 5, 8)).toContain("Take profit");
    expect(lossCheck(-2.1, 0.35, 2.1, 3, 5, 8)).toContain("Stop loss reached");
    expect(lossCheck(0, 0.35, 2.1, 3, 8, 8)).toContain("Trade limit");
    expect(lossCheck(NaN, 0.35, 2.1, 3, 0, 8)).toBeTruthy();
  });
});
describe("Quote replay", () => {
  it("rejects incomplete or unsigned barriers and contracts with variable payout", () => {
    expect(checkTerms({ ...band, contract: "RANGE" })).toBe(true);
    expect(checkTerms({ ...plan, contract: "RANGE" })).toBe(false);
    expect(checkTerms({ ...plan, contract: "ONETOUCH", barrier: "0.5" })).toBe(
      false,
    );
    expect(checkTerms({ ...plan, contract: "ACCU" })).toBe(false);
  });
  it("uses strict comparisons at expiry and inclusive touch on the path", () => {
    const ok = (contract: Terms["contract"], move: number) =>
      pays({ ...band, contract }, move, -1, 1);
    expect(ok("RANGE", 0)).toBe(false);
    expect(ok("UPORDOWN", 0)).toBe(true);
    expect(ok("EXPIRYRANGE", 0)).toBe(true);
    expect(ok("EXPIRYRANGE", 1)).toBe(false);
    expect(ok("EXPIRYMISS", -1)).toBe(false);
    expect(ok("EXPIRYMISS", -1.1)).toBe(true);
    expect(
      pays({ ...plan, contract: "ONETOUCH", barrier: "-1" }, 0, -1, 0.5),
    ).toBe(true);
    expect(
      pays({ ...plan, contract: "NOTOUCH", barrier: "+1" }, 0, -1, 0.5),
    ).toBe(true);
    expect(pays(plan, 0, -1, 1)).toBe(false);
    expect(pays({ ...plan, contract: "PUT", barrier: "+1" }, 1, -1, 1)).toBe(
      false,
    );
  });
  it("holds out the last 150 ticks, uses disjoint windows and breaks at gaps", () => {
    const e = evidence(plan, tape);
    expect(e).toMatchObject({ wins: 40, n: 40, step: 1 });
    expect(
      evidence(
        plan,
        tape.map((v, i) => (i >= 120 ? tick(i + 1, 1) : v)),
      ),
    ).toEqual(e);
    expect(
      evidence(
        plan,
        tape.filter((x) => x.epoch !== 5),
      ).n,
    ).toBe(39);
    expect(evidence({ ...plan, barrier: "+0.02" }, tape).wins).toBe(0);
    expect(lowerBound(20, 40)).toBeCloseTo(0.35199, 4);
  });
  it("checks price against both estimates and fails closed with sparse evidence", () => {
    const e = evidence(plan, tape);
    const pass = assess(plan, quote, e, 2);
    expect(pass.p).toBeCloseTo(0.78);
    expect(pass.ev).toBeCloseTo(56);
    expect(pass.breakEven).toBe(0.5);
    expect(assess(plan, quote, { ...e, low: 0.49 }, 2).ev).toBeCloseTo(-6);
    expect(assess(plan, quote, { ...e, n: 39 }, 2).p).toBe(0);
    for (const payout of [NaN, Infinity, 0.35, 0])
      expect(() => assess(plan, { ...quote, payout }, e, 2)).toThrow();
  });
  it("starts at the next tick, separates skipped winners, and discards gaps", () => {
    const t = trial();
    expect(follow(t, tick(2))).toBeNull();
    expect(follow(t, tick(3))).toBeNull();
    const result = follow(t, tick(4));
    if (!result || result === "gap") throw Error("missing result");
    expect(result).toMatchObject({
      entry: 2,
      end: 4,
      win: true,
      passed: false,
      net: 0.35,
    });
    expect(score([result])).toMatchObject({
      n: 1,
      wins: 1,
      cost: 0.35,
      net: 0.35,
    });
    expect(follow(trial(), tick(3))).toBe("gap");
  });
  it("times expiry from entry, including a loss when the price is unchanged", () => {
    const t = trial();
    t.plan = { ...plan, unit: "s", duration: 3 };
    t.step = 2;
    expect(follow(t, tick(3))).toBeNull();
    expect(follow(t, tick(5))).toBeNull();
    expect(follow(t, tick(7, tick(3).quote))).toMatchObject({
      win: false,
      end: 7,
      net: -0.35,
    });
  });
});
