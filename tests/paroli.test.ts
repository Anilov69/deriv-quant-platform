import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ParoliSniperPage from "@/pages/ParoliSniperPage";
import {
  PAROLI_DEFAULT_MODE,
  PROGRESSION_MODES,
  advanceDrought,
  advanceTierDrought,
  autoStopLoss,
  autoTakeProfit,
  buildModePlan,
  buildParoliPlan,
  clampStakeForTier,
  clampThreshold,
  computeSettledBurstPnl,
  crossPhysicsStakeSplit,
  cushionStakeSplit,
  decimalsFromPip,
  digitFromQuote,
  digitStreamQuality,
  droughtForTier,
  emptyDrought,
  emptyTierDrought,
  evaluateMomentumRegime,
  findTrigger,
  formatTouchBarrier,
  houseMoneyFreeRolls,
  manualTail,
  outcomeTone,
  parachuteRollBudget,
  resolveActiveTier,
  seedDroughts,
  seedTierDroughts,
  stepStakeFor,
  triCushionStakeSplit,
} from "@/utils/paroliMath";
import type { RadarDrought } from "@/utils/paroliMath";

function card(patch: Partial<RadarDrought>): RadarDrought {
  return {
    symbol: "1HZ100V",
    high: 0,
    low: 0,
    enabled: true,
    ready: true,
    overAvailable: true,
    underAvailable: true,
    order: 0,
    ...patch,
  };
}

describe("ParoliSniperPage runtime render check", () => {
  it("renders cleanly without any TDZ or runtime hook error", () => {
    const html = renderToStaticMarkup(
      createElement(ParoliSniperPage, {
        sessionRef: { current: null },
        connected: false,
        symbols: [
          { symbol: "1HZ10V", name: "Volatility 10 (1s) Index", pip: 0.01, family: "continuous" },
          { symbol: "1HZ75V", name: "Volatility 75 (1s) Index", pip: 0.01, family: "continuous" },
        ],
        accounts: [{ id: "VRTC1234", currency: "USD", kind: "demo", label: "Demo" }],
        accountId: "VRTC1234",
        accountKind: "demo",
        balance: 13.0,
        currency: "USD",
        onConnect: () => undefined,
        onAccountChange: () => undefined,
        onNotice: () => undefined,
        bindContractListener: () => undefined,
      }),
    );
    expect(html).toContain("Multi-Symbol Paroli Sniper");
    expect(html).toContain("Asymmetric payout ladder");
    expect(html).toContain("Losses cleared / win");
  });
});

describe("digit extraction and multi-tier drought trackers", () => {
  it("keeps trailing zeros from a fixed-width quote", () => {
    expect(digitFromQuote(1794.2, 2)).toBe(0);
    expect(digitFromQuote(1794.29, 2)).toBe(9);
    expect(digitFromQuote(1794.2, 1)).toBe(2);
    expect(decimalsFromPip(0.01)).toBe(2);
    expect(decimalsFromPip(0.001)).toBe(3);
  });

  it("counts 30% tail droughts independently", () => {
    let state = emptyDrought();
    for (const digit of [7, 8, 0, 1, 3, 4]) state = advanceDrought(state, digit);
    expect(state).toEqual({ high: 4, low: 2, lastDigit: 4, ticks: 6 });
  });

  it("tracks 40% (O5/U4) and 50% (O4/U5) droughts independently", () => {
    let tier = emptyTierDrought();
    for (const digit of [6, 3, 4, 5]) tier = advanceTierDrought(tier, digit);
    expect(tier).toEqual({
      high40: 3,
      low40: 2,
      high50: 0,
      low50: 1,
    });
    const seeded = seedTierDroughts([6, 3, 4, 5], 0);
    expect(seeded).toEqual(tier);
    expect(droughtForTier({ high: 9, low: 1, ...tier }, "40")).toEqual({ high: 3, low: 2 });
    expect(droughtForTier({ high: 9, low: 1, ...tier }, "50")).toEqual({ high: 0, low: 1 });
  });

  it("seeds 30% counters from the 50-tick history", () => {
    const state = seedDroughts([7, 8, 0, 1, 3, 4], 0);
    expect(state.high).toBe(4);
    expect(state.low).toBe(2);
    expect(state.ticks).toBe(6);
  });
});

describe("entropy-gated Step-1 radar trigger priority", () => {
  it("picks the longest eligible drought across the pool", () => {
    const trigger = findTrigger(
      [
        card({ symbol: "1HZ10V", high: 9, low: 2, order: 0 }),
        card({ symbol: "1HZ25V", high: 8, low: 11, order: 1 }),
      ],
      8,
      "both",
    );
    expect(trigger).toEqual({ symbol: "1HZ25V", tail: "under", drought: 11 });
  });

  it("penalizes sticky low-entropy feeds in favor of clean high-dispersion feeds", () => {
    const sticky = digitStreamQuality([2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4]);
    const clean = digitStreamQuality([0, 5, 2, 8, 1, 9, 4, 7, 3, 6, 8, 1, 5, 0, 9, 3, 7, 2, 6, 4]);
    expect(sticky.cleanDispersion).toBe(false);
    expect(clean.cleanDispersion).toBe(true);

    const trigger = findTrigger(
      [
        card({
          symbol: "1HZ10V",
          high: 7,
          order: 0,
          entropy: sticky.entropy,
          repeatRate: sticky.repeatRate,
          sampleCount: sticky.sampleCount,
        }),
        card({
          symbol: "1HZ75V",
          high: 6,
          order: 1,
          entropy: clean.entropy,
          repeatRate: clean.repeatRate,
          sampleCount: clean.sampleCount,
        }),
      ],
      6,
      "over",
    );
    expect(trigger?.symbol).toBe("1HZ75V");
  });

  it("respects direction and unsupported-tail flags", () => {
    const onlyOver = findTrigger(
      [card({ symbol: "JD10", high: 12, low: 0, overAvailable: false, underAvailable: true })],
      8,
      "both",
    );
    expect(onlyOver).toBeNull();
    expect(findTrigger([card({ high: 9, low: 12 })], 8, "over")).toEqual({
      symbol: "1HZ100V",
      tail: "over",
      drought: 9,
    });
  });

  it("does not arm warming or disabled cards", () => {
    expect(findTrigger([card({ high: 20, ready: false })], 8, "both")).toBeNull();
    expect(findTrigger([card({ high: 20, enabled: false })], 8, "both")).toBeNull();
  });

  it("clamps the threshold to the supported 4-20 range", () => {
    expect(clampThreshold(2)).toBe(4);
    expect(clampThreshold(25)).toBe(20);
    expect(clampThreshold(8.4)).toBe(8);
  });

  it("chooses the deeper manual tail and honors a locked direction", () => {
    expect(manualTail("both", 4, 9)).toBe("under");
    expect(manualTail("both", 9, 4)).toBe("over");
    expect(manualTail("under", 20, 0)).toBe("under");
  });
});

describe("Asymmetric multi-loss-clearing funnel, Parachute Shield, and Step-2 splits", () => {
  it("defaults to adaptive_regime while preserving all 6 legacy modes", () => {
    expect(PAROLI_DEFAULT_MODE).toBe("adaptive_regime");
    expect(PROGRESSION_MODES).toEqual([
      "adaptive_regime",
      "paroli_cushion",
      "cross_physics_smash",
      "tri_cushion",
      "widening_funnel",
      "classic_tail",
      "parachute_skim",
    ]);
  });

  it("clears 2.9x guaranteed to 6.7x losses on 3-step 40% Asymmetric Funnel ($0.35 base risk)", () => {
    const funnel40 = buildModePlan("adaptive_regime", 0.35, 3, 100, "over", "40", "chop", false);
    expect(funnel40.maxRisk).toBe(0.35);
    expect(funnel40.steps[0].payout).toBe(0.85); // 40% Over 5
    expect(funnel40.steps[1].payout).toBe(1.66); // 50% Over 4 accelerator
    expect(funnel40.steps[2].legs.map((l) => l.stake)).toEqual([0.83, 0.83]); // 10-Digit Cushion
    expect(funnel40.guaranteedNet).toBe(1.0); // $1.35 - $0.35 = +$1.00 (~2.9x losses cleared!)
    expect(funnel40.netProfit).toBe(2.35); // $2.70 - $0.35 = +$2.35 (6.7x losses cleared!)
    expect(funnel40.floorLossesCleared).toBe(2.86);
    expect(funnel40.peakLossesCleared).toBe(6.71);
  });

  it("locks $0.35 principal on Step-1 win when Parachute Shield is ON ($0.00 Step-2 miss, +$0.99/+$1.98 Step-3 lock)", () => {
    expect(parachuteRollBudget(0.85, 0.35, true)).toEqual({ deployable: 0.5, lockedPrincipal: 0.35 });
    const shielded = buildModePlan("adaptive_regime", 0.35, 3, 100, "over", "40", "chop", true);
    expect(shielded.step2MissPnL).toBe(0);
    expect(shielded.guaranteedNet).toBe(0.99);
    expect(shielded.netProfit).toBe(1.98);
  });

  it("splits 30%, 40%, and 50% 2-step payouts accurately across Cushion and Cross-Physics", () => {
    expect(crossPhysicsStakeSplit(1.12)).toMatchObject({ touchStake: 0.35, digitStake: 0.77, unspent: 0, dualLeg: true });
    expect(cushionStakeSplit(0.85)).toEqual({ over3Stake: 0.43, under6Stake: 0.42, unspent: 0, dualLeg: true });
    expect(crossPhysicsStakeSplit(0.85)).toEqual({ touchStake: 0.35, digitStake: 0.5, unspent: 0, dualLeg: true });
    expect(clampStakeForTier(0.35, "50", 2)).toBe(0.36);
    expect(cushionStakeSplit(0.7)).toEqual({ over3Stake: 0.35, under6Stake: 0.35, unspent: 0, dualLeg: true });

    const plan50 = buildModePlan("adaptive_regime", 0.36, 2, 100, "over", "50", "chop");
    expect(plan50.guaranteedNet).toBe(0.21);
    expect(plan50.netProfit).toBe(0.78);
  });

  it("shifts Two-Stage Velocity Vault from 40% to 30% once +$0.70 profit is banked", () => {
    expect(resolveActiveTier("40", true, 0.34, 0.35)).toEqual({
      tier: "40",
      stage: "cushion_build",
      shiftTarget: 0.7,
    });
    expect(resolveActiveTier("40", true, 0.7, 0.35)).toEqual({
      tier: "30",
      stage: "house_velocity",
      shiftTarget: 0.7,
    });
    expect(houseMoneyFreeRolls(1.05, 0.35)).toBe(3);
  });

  it("locks 0.01 remainder across three 0.37 Tri-Cushion legs", () => {
    expect(triCushionStakeSplit(1.12)).toEqual({ triLegStake: 0.37, unspent: 0.01, usable: true });
    expect(triCushionStakeSplit(1.02).usable).toBe(false);
  });
});

describe("regime-adaptive router, barrier hygiene, and multi-leg settlement summation", () => {
  it("sanitizes ONETOUCH offsets and prevents malformed double signs", () => {
    expect(formatTouchBarrier("-+0.42", 0.01, 2, -1)).toBe("-0.42");
    expect(formatTouchBarrier("0.005", 0.01, 2, 1)).toBe("+0.25");
  });

  it("routes momentum vs chop across 1HZ buffers using >= 1.50x ATR15 and ER3 >= 0.65", () => {
    const chopBuffers = {
      "1HZ10V": [100, 100.1, 100.0, 100.1, 100.0, 100.05],
      "1HZ75V": [200, 200.2, 200.0, 200.15, 200.02, 200.08],
    };
    const feeds = {
      "1HZ10V": { decimals: 2, centerDrought: 2, ready: true },
      "1HZ75V": { decimals: 2, centerDrought: 7, ready: true },
    };
    const chopRoute = evaluateMomentumRegime(["1HZ10V", "1HZ75V"], feeds, chopBuffers, "1HZ10V");
    expect(chopRoute.regime).toBe("chop");
    expect(chopRoute.symbol).toBe("1HZ75V");

    const momentumBuffers = {
      ...chopBuffers,
      "1HZ10V": [100, 100.05, 100.02, 100.07, 100.04, 100.2, 100.38, 100.58],
    };
    const momRoute = evaluateMomentumRegime(["1HZ10V", "1HZ75V"], feeds, momentumBuffers, "1HZ75V");
    expect(momRoute.regime).toBe("momentum");
    expect(momRoute.symbol).toBe("1HZ10V");
    expect(momRoute.efficiencyRatio3).toBeGreaterThanOrEqual(0.65);
  });

  it("sums settled payouts accurately across 2-step and 3-step multi-leg bursts", () => {
    const doubleSmash = computeSettledBurstPnl(
      [
        { step: 1, stake: 0.35, collected: 0.85, status: "won" },
        { step: 2, stake: 0.5, collected: 0.82, status: "won" },
        { step: 2, stake: 0.35, collected: 0.93, status: "won" },
      ],
      0.35,
    );
    expect(doubleSmash).toBe(1.4);

    const step3CushionOverlap = computeSettledBurstPnl(
      [
        { step: 1, stake: 0.35, collected: 0.85, status: "won" },
        { step: 2, stake: 0.85, collected: 1.66, status: "won" },
        { step: 3, stake: 0.83, collected: 1.35, status: "won" },
        { step: 3, stake: 0.83, collected: 1.35, status: "won" },
      ],
      0.35,
    );
    expect(step3CushionOverlap).toBe(2.35);

    const parachuteEven = computeSettledBurstPnl(
      [
        { step: 1, stake: 0.35, collected: 0.85, status: "won" },
        { step: 2, stake: 0.5, collected: 0, status: "lost" },
      ],
      0.35,
    );
    expect(parachuteEven).toBe(0);

    expect(outcomeTone("CROSS_PHYSICS_DOUBLE_SMASH")).toBe("win");
    expect(outcomeTone("CUSHION_LOCK_WIN")).toBe("win");
    expect(outcomeTone("PARACHUTE_BREAK_EVEN")).toBe("neutral");
    expect(outcomeTone("STEP_1_MISS")).toBe("loss");
  });
});

describe("Paroli plan", () => {
  it("matches the 2-step house-money example at a 2.92x multiple", () => {
    const plan = buildParoliPlan(0.35, 2, 100, 2.92);
    expect(plan.steps.map((step) => step.stake)).toEqual([0.35, 1.02]);
    expect(plan.steps.map((step) => step.payout)).toEqual([1.02, 2.98]);
    expect(plan.netProfit).toBe(2.63);
    expect(plan.roiPct).toBe(751.43);
    expect(plan.breakevenMisses).toBeCloseTo(7.514, 3);
    expect(plan.maxRisk).toBe(0.35);
  });

  it("calculates the 8x auto stop and quarter-rounded auto target", () => {
    expect(autoStopLoss(0.35)).toBe(2.8);
    expect(autoTakeProfit(2.63)).toBe(5.25);
  });

  it("rolls a third step at full reinvestment", () => {
    const plan = buildParoliPlan(0.35, 3, 100, 2.92);
    expect(plan.steps.map((step) => step.stake)).toEqual([0.35, 1.02, 2.98]);
    expect(plan.finalPayout).toBe(8.7);
    expect(plan.netProfit).toBe(8.35);
  });

  it("uses a reduced roll at 75 percent and still never risks more than the base", () => {
    const plan = buildParoliPlan(0.35, 2, 75, 2.92);
    expect(stepStakeFor(1.02, 75)).toBe(0.77);
    expect(plan.steps[1].stake).toBe(0.77);
    expect(plan.maxRisk).toBe(0.35);
    expect(plan.netProfit).toBe(2.15);
  });
});
