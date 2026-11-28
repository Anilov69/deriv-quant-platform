import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ContractOffer } from "@/deriv";
import HorizonScissorsPage from "@/pages/HorizonScissorsPage";
import {
  buildScissorsCsv,
  buildScissorsGeometry,
  computeScissorsSettledResult,
  computeScissorsZoneProbabilities,
  estimateShrunkSigma,
  evaluateScissorsExit,
  evaluateScissorsQuotes,
  extractScissorsSpec,
  sanitizeScissorsBarrier,
  sizeScissorsLegStake,
} from "@/utils/horizonScissorsMath";

function offer(
  contractType: string,
  min: string,
  max: string,
  barrier: string | null = "+0.40",
  pip = 0.01,
  minContractStake = 0.35,
): ContractOffer {
  return {
    contractType,
    contractCategory: "touch",
    minContractDuration: min,
    maxContractDuration: max,
    expiryType: "intraday",
    barrier,
    defaultStake: 0.35,
    minContractStake,
    pipSize: pip,
    underlyingSymbol: "1HZ100V",
  };
}

describe("Page 09 HorizonScissorsPage SSR render check", () => {
  it("renders cleanly without TDZ, hook, or canvas runtime errors in both disconnected and connected states", () => {
    const baseProps = {
      sessionRef: { current: null },
      accounts: [{ id: "VRTC1001", currency: "USD", kind: "demo" as const, label: "Demo" }],
      accountId: "VRTC1001",
      accountKind: "demo" as const,
      balance: 13.0,
      currency: "USD",
      onConnect: () => undefined,
      onAccountChange: () => undefined,
      onNotice: () => undefined,
      bindContractListener: () => undefined,
      bindNavigationGuard: () => undefined,
    };
    const disconnectedHtml = renderToStaticMarkup(createElement(HorizonScissorsPage, { ...baseProps, connected: false }));
    expect(disconnectedHtml).toContain("THE HORIZON SCISSORS DESK");
    expect(disconnectedHtml).toContain("Zero Double-Loss Immunity");
    expect(disconnectedHtml).toContain("CONNECT DERIV");

    const connectedHtml = renderToStaticMarkup(createElement(HorizonScissorsPage, { ...baseProps, connected: true }));
    expect(connectedHtml).toContain("ARM SCISSORS");
  });
});

describe("Subordinate First-Passage Immunity & Payoff Partition", () => {
  it("enforces b_inner <= b_outer, T_short < T_long, and >= 20*pipSize barrier hygiene", () => {
    expect(sanitizeScissorsBarrier("-+0.42", 0.01, -1)).toEqual({ barrier: "-0.42", offset: 0.42 });
    expect(sanitizeScissorsBarrier("0.0005", 0.01, 1)).toEqual({ barrier: "+0.20", offset: 0.2 });

    const spec = extractScissorsSpec("1HZ100V", [
      offer("NOTOUCH", "5t", "10t", "+0.40", 0.01, 0.35),
      offer("ONETOUCH", "15s", "3600s", "+0.35", 0.01, 0.35),
    ]);
    expect(spec).not.toBeNull();
    const plan = buildScissorsGeometry({ spec: spec!, sigmaRealized: 0.22, legStake: 0.35, preferredLongSec: 15 });
    expect(plan).not.toBeNull();
    expect(plan!.outerOffset).toBeGreaterThanOrEqual(plan!.innerOffset);
    expect(plan!.longSecEq).toBeGreaterThan(plan!.shortSecEq);
  });

  it("proves zero double-loss probability and bounded <$0.35 net risk on $0.35 base unit", () => {
    const spec = extractScissorsSpec("1HZ100V", [
      offer("NOTOUCH", "5t", "10t", "+0.45"),
      offer("ONETOUCH", "15s", "300s", "+0.35"),
    ])!;
    const plan = buildScissorsGeometry({ spec, sigmaRealized: 0.2, legStake: 0.35, preferredLongSec: 15 })!;
    const zones = computeScissorsZoneProbabilities(plan.innerOffset, plan.outerOffset, 0.2, plan.shortSecEq, plan.longSecEq);
    expect(zones.pZeroLossImpossible).toBe(true);
    expect(zones.pZone1Surge + zones.pZone2DoubleWin + zones.pZone3ShieldOnly).toBeCloseTo(1, 6);

    const evaluation = evaluateScissorsQuotes(
      plan,
      { ask: 0.35, payout: 0.78 }, // Leg 1 ONETOUCH (~2.23x)
      { ask: 0.35, payout: 0.48 }, // Leg 2 NOTOUCH (~1.37x)
    );
    expect(evaluation.zone1SurgeNet).toBe(0.08); // +$0.08 net green if outer moat breached early!
    expect(evaluation.zone2DoubleWinNet).toBe(0.56); // +$0.56 Golden 2x Double-Harvest!
    expect(evaluation.unsalvagedWorstNet).toBe(-0.22); // Strictly < $0.35 base unit!
    expect(evaluation.immunitySatisfied).toBe(true);
    expect(evaluation.exposureBounded).toBe(true);
  });
});

describe("Two-Phase Optimal-Stopping Exit, Final-Tick Guard, and Principal Shield", () => {
  it("never sells during Phase 1 (shield open) or when remainingTicks <= 1 / remainingSeconds <= 2", () => {
    const base = {
      shieldSettled: false,
      shieldWon: false,
      shieldCollected: 0,
      totalOutlay: 0.7,
      otAsk: 0.35,
      otPayout: 0.8,
      otBid: 0.72,
      otPeakBid: 0.72,
      otIsValidToSell: true,
      otIsSold: false,
      remainingTicks: 8,
      remainingSeconds: 8,
      spot: 1000,
      entrySpot: 1000,
      innerOffset: 0.5,
      polarity: 1 as const,
      salvageEnabled: true,
    };
    expect(evaluateScissorsExit(base).action).toBe("hold");
    expect(evaluateScissorsExit({ ...base, shieldSettled: true, shieldWon: true, shieldCollected: 0.48, remainingTicks: 1 }).action).toBe("hold");
    expect(evaluateScissorsExit({ ...base, shieldSettled: true, shieldWon: true, shieldCollected: 0.48, remainingSeconds: 2 }).action).toBe("hold");
  });

  it("triggers Phase-2 Dead-Ticket Salvage on adverse drift and Trailing Harvest on runner pullback", () => {
    const phase2 = {
      shieldSettled: true,
      shieldWon: true,
      shieldCollected: 0.48,
      totalOutlay: 0.7,
      otAsk: 0.35,
      otPayout: 0.8,
      otBid: 0.12,
      otPeakBid: 0.35,
      otIsValidToSell: true,
      otIsSold: false,
      remainingTicks: 7,
      remainingSeconds: 7,
      spot: 999.5, // -0.50 adverse move vs +0.50 innerOffset
      entrySpot: 1000,
      innerOffset: 0.5,
      polarity: 1 as const,
      salvageEnabled: true,
    };
    expect(evaluateScissorsExit(phase2).action).toBe("sell_salvage");

    const runnerPullback = {
      ...phase2,
      spot: 1000.32,
      otPeakBid: 0.52, // >= 55% of 0.80
      otBid: 0.4, // <= 82% of 0.52; 0.48 + 0.40 - 0.70 = +$0.18 net!
    };
    expect(evaluateScissorsExit(runnerPullback).action).toBe("sell_harvest");
  });

  it("locks $0.35 base unit when sessionPnl <= 0 and sums settled multi-leg payouts accurately", () => {
    expect(sizeScissorsLegStake({ sessionPnl: 0, baseStake: 0.55, minSymbolStake: 0.35, profitScaling: true })).toBe(0.35);
    expect(sizeScissorsLegStake({ sessionPnl: -0.4, baseStake: 0.55, minSymbolStake: 0.35, profitScaling: true })).toBe(0.35);
    expect(sizeScissorsLegStake({ sessionPnl: 1.5, baseStake: 0.35, minSymbolStake: 0.35, profitScaling: true })).toBe(0.4);

    const doubleWin = computeScissorsSettledResult([
      { role: "onetouch", buyPrice: 0.35, collected: 0.78, won: true, earlySold: false },
      { role: "notouch", buyPrice: 0.35, collected: 0.48, won: true, earlySold: false },
    ]);
    expect(doubleWin.netPnl).toBe(0.56);
    expect(doubleWin.outcome).toBe("GOLDEN_DOUBLE_HARVEST");

    const surgeWin = computeScissorsSettledResult([
      { role: "onetouch", buyPrice: 0.35, collected: 0.76, won: true, earlySold: false },
      { role: "notouch", buyPrice: 0.35, collected: 0, won: false, earlySold: false },
    ]);
    expect(surgeWin.netPnl).toBe(0.06);
    expect(surgeWin.outcome).toBe("SURGE_IMMUNITY_WIN");

    const ticks = Array.from({ length: 50 }, (_, i) => ({ epoch: 1000 + i, quote: 500 + (i % 2 === 0 ? 0.15 : -0.15) }));
    expect(estimateShrunkSigma(ticks, "1HZ100V").ready).toBe(true);
    expect(buildScissorsCsv([])).toContain("Horizons (NT / OT)");
  });
});
