import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ContractOffer } from "@/deriv";
import HorizonScissorsPage from "@/pages/HorizonScissorsPage";
import {
  SCISSORS_DEFAULT_MIN_EDGE,
  SCISSORS_INTERLEAVED_SYMBOLS,
  SCISSORS_SEED_TICKS,
  SCISSORS_STAGGER_MS,
  SCISSORS_SYMBOLS,
  SCISSORS_UNIVERSE,
  buildScissorsCsv,
  buildScissorsGeometry,
  computePhase2ContinuationProb,
  computeScissorsSettledResult,
  computeScissorsZoneProbabilities,
  estimateShrunkSigma,
  evaluateScissorsExit,
  evaluateScissorsQuotes,
  extractScissorsSpec,
  normalCdf,
  normalQuantile,
  sanitizeScissorsBarrier,
  sizeScissorsLegStake,
  sizeScissorsWings,
} from "@/utils/horizonScissorsMath";

function offer(
  contractType: string,
  min: string,
  max: string,
  barrier: string | null = "+0.40",
  pip = 0.01,
  minContractStake = 0.35,
  underlyingSymbol = "1HZ100V",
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
    underlyingSymbol,
  };
}

describe("Page 09 HorizonScissorsPage SSR render & 10-market Volatility Universe", () => {
  it("replaces unavailable JD* indices with 10/10 Touch-capable Volatility indices (1HZ* + R_*)", () => {
    expect(SCISSORS_SYMBOLS).toEqual([
      "1HZ10V",
      "1HZ25V",
      "1HZ50V",
      "1HZ75V",
      "1HZ100V",
      "R_10",
      "R_25",
      "R_50",
      "R_75",
      "R_100",
    ]);
    expect(SCISSORS_SYMBOLS.some((s) => s.startsWith("JD"))).toBe(false);
    expect(SCISSORS_UNIVERSE.filter((m) => m.tickSeconds === 2).map((m) => m.symbol)).toEqual([
      "R_10",
      "R_25",
      "R_50",
      "R_75",
      "R_100",
    ]);
  });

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
    expect(disconnectedHtml).toContain("R_100");
    expect(disconnectedHtml).toContain("CONNECT DERIV");

    const connectedHtml = renderToStaticMarkup(createElement(HorizonScissorsPage, { ...baseProps, connected: true }));
    expect(connectedHtml).toContain("ARM SCISSORS");
  });
});

describe("Subordinate First-Passage Immunity, 1d/24h Duration Parsing & Payoff Partition", () => {
  it("parses cross-unit intraday offers (15s to 1d / 24h) and prefers fast 5t x 10t ticks when intraday starts at 2m", () => {
    expect(sanitizeScissorsBarrier("-+0.42", 0.01, -1)).toEqual({ barrier: "-0.42", offset: 0.42 });
    expect(sanitizeScissorsBarrier("0.0005", 0.01, 1)).toEqual({ barrier: "+0.10", offset: 0.1 });

    // Verify R_50 uses 0.0001 defaultPip even when contracts_for omits pipSize (pipSize: 0)
    const r50NoPip = extractScissorsSpec("R_50", [
      offer("NOTOUCH", "5t", "10t", "+0.0215", 0, 0.35, "R_50"),
      offer("ONETOUCH", "5t", "10t", "+0.0215", 0, 0.35, "R_50"),
    ]);
    expect(r50NoPip).not.toBeNull();
    expect(r50NoPip!.pipSize).toBe(0.0001);
    const r50LowSpotPlan = buildScissorsGeometry({
      spec: r50NoPip!,
      sigmaRealized: 0.0068, // R_50 around spot ~76.54
      legStake: 0.35,
      preferredLongSec: "auto",
    })!;
    expect(r50LowSpotPlan.innerOffset).toBeLessThan(0.05); // Never forced to +0.20!

    // Case 1: Deriv returns "15s" to "1d" intraday ONETOUCH
    const intradaySpec = extractScissorsSpec("1HZ100V", [
      offer("NOTOUCH", "5t", "10t", "+0.40", 0.01, 0.35, "1HZ100V"),
      offer("ONETOUCH", "15s", "1d", "+0.35", 0.01, 0.35, "1HZ100V"),
    ]);
    expect(intradaySpec).not.toBeNull();
    const plan15s = buildScissorsGeometry({
      spec: intradaySpec!,
      sigmaRealized: 0.22,
      legStake: 0.35,
      preferredLongSec: "auto",
    })!;
    expect(plan15s.shortUnit).toBe("t");
    expect(plan15s.longUnit).toBe("s");
    expect(plan15s.longDuration).toBe(15);
    expect(plan15s.outerOffset).toBeGreaterThanOrEqual(plan15s.innerOffset);

    // Case 2: Deriv returns 5t-10t tick + "2m"-"365d" intraday on R_50 (dt = 2s) -> prefers fast 5t x 10t (10s x 20s)!
    const tickSpec = extractScissorsSpec("R_50", [
      offer("NOTOUCH", "5t", "10t", "+0.08", 0.0001, 0.35, "R_50"),
      offer("ONETOUCH", "5t", "10t", "+0.08", 0.0001, 0.35, "R_50"),
      offer("ONETOUCH", "2m", "365d", "+0.35", 0.0001, 0.35, "R_50"),
    ]);
    expect(tickSpec).not.toBeNull();
    expect(tickSpec!.tickSeconds).toBe(2);
    const planR50 = buildScissorsGeometry({
      spec: tickSpec!,
      sigmaRealized: 0.03,
      legStake: 0.35,
      preferredLongSec: "auto",
    })!;
    expect(planR50.shortDuration).toBe(5);
    expect(planR50.longDuration).toBe(10);
    expect(planR50.longUnit).toBe("t");
    expect(planR50.shortSecEq).toBe(10);
    expect(planR50.longSecEq).toBe(20);
    expect(planR50.outerOffset).toBeGreaterThanOrEqual(planR50.innerOffset);
  });

  it("proves zero double-loss probability, bounded <$0.35 net risk, and passes auto-entry gate under realistic Deriv spread", () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
    expect(normalCdf(1.959964)).toBeCloseTo(0.975, 5);
    expect(normalCdf(-0.8)).toBeCloseTo(0.211855, 5);
    expect(normalCdf(normalQuantile(0.2125))).toBeCloseTo(0.2125, 5);

    const spec = extractScissorsSpec("1HZ100V", [
      offer("NOTOUCH", "5t", "10t", "+0.35"),
      offer("ONETOUCH", "15s", "1d", "+0.35"),
    ])!;
    const plan = buildScissorsGeometry({ spec, sigmaRealized: 0.2, legStake: 0.35, preferredLongSec: "15s" })!;
    const zones = computeScissorsZoneProbabilities(plan.innerOffset, plan.outerOffset, 0.2, plan.shortSecEq, plan.longSecEq, 1);
    expect(zones.pZeroLossImpossible).toBe(true);
    expect(zones.pZone1Surge + zones.pZone2DoubleWin + zones.pZone3ShieldOnly).toBeCloseTo(1, 6);

    const evaluation = evaluateScissorsQuotes(
      plan,
      { ask: 0.35, payout: 0.77 }, // Realistic ~2.20x ONETOUCH quote (with Deriv ~3.2% vig)
      { ask: 0.35, payout: 0.46 }, // Realistic ~1.31x NOTOUCH quote (with Deriv ~3.2% vig)
    );
    expect(evaluation.zone1SurgeNet).toBe(0.07);
    expect(evaluation.zone2DoubleWinNet).toBe(0.53);
    expect(evaluation.unsalvagedWorstNet).toBe(-0.24);
    expect(evaluation.immunitySatisfied).toBe(true);
    expect(evaluation.exposureBounded).toBe(true);
    expect(evaluation.edgePctOnRisk).toBeGreaterThanOrEqual(SCISSORS_DEFAULT_MIN_EDGE);

    // Verify tight-cap sweet spot (-$0.25 cap) strictly outranks crept wide barrier ($1.00 OT / $0.37 NT, -$0.33 cap) on 5t x 10t
    const tickSpec10 = extractScissorsSpec("1HZ10V", [
      offer("NOTOUCH", "5t", "10t", "+0.33", 0.01, 0.35, "1HZ10V"),
      offer("ONETOUCH", "5t", "10t", "+0.33", 0.01, 0.35, "1HZ10V"),
    ])!;
    const tightPlan = buildScissorsGeometry({ spec: tickSpec10, sigmaRealized: 0.17, legStake: 0.35, preferredLongSec: "10t" })!;
    const widePlan = { ...tightPlan, innerOffset: 0.51, outerOffset: 0.51, innerBarrier: "+0.51", outerBarrier: "+0.51" };
    // Live Deriv 5t x 10t quotes observed on 1HZ10V/R_75 ($0.73-$0.77 OT, $0.45-$0.46 NT) MUST pass SCISSORS_DEFAULT_MIN_EDGE!
    const liveTightQuoteEval = evaluateScissorsQuotes(tightPlan, { ask: 0.35, payout: 0.73 }, { ask: 0.35, payout: 0.45 });
    expect(liveTightQuoteEval.immunitySatisfied).toBe(true);
    expect(liveTightQuoteEval.edgePctOnRisk).toBeGreaterThanOrEqual(SCISSORS_DEFAULT_MIN_EDGE);

    const tightEval = evaluateScissorsQuotes(tightPlan, { ask: 0.35, payout: 0.77 }, { ask: 0.35, payout: 0.46 });
    const wideEval = evaluateScissorsQuotes(widePlan, { ask: 0.35, payout: 1.0 }, { ask: 0.35, payout: 0.37 });
    expect(tightEval.edgePctOnRisk).toBeGreaterThan(wideEval.edgePctOnRisk);
    expect(wideEval.edgePctOnRisk).toBeLessThan(SCISSORS_DEFAULT_MIN_EDGE);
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
      spot: 999.5,
      entrySpot: 1000,
      innerOffset: 0.5,
      polarity: 1 as const,
      salvageEnabled: true,
    };
    expect(evaluateScissorsExit(phase2).action).toBe("sell_salvage");

    const runnerPullback = {
      ...phase2,
      spot: 1000.32,
      otPeakBid: 0.52,
      otBid: 0.4,
    };
    expect(evaluateScissorsExit(runnerPullback).action).toBe("sell_harvest");
  });

  it("normalizes per-second sigma across 1s (1HZ*) and 2s (R_*) feeds and sums settled payouts accurately", () => {
    expect(sizeScissorsLegStake({ sessionPnl: 0, baseStake: 0.55, minSymbolStake: 0.35, profitScaling: true })).toBe(0.35);
    expect(sizeScissorsLegStake({ sessionPnl: -0.4, baseStake: 0.55, minSymbolStake: 0.35, profitScaling: true })).toBe(0.35);
    expect(sizeScissorsLegStake({ sessionPnl: 1.5, baseStake: 0.35, minSymbolStake: 0.35, profitScaling: true })).toBe(0.4);

    const ticks1s = Array.from({ length: 40 }, (_, i) => ({ epoch: 1000 + i, quote: 500 + (i % 2 === 0 ? 0.2 : -0.2) }));
    const ticks2s = Array.from({ length: 40 }, (_, i) => ({ epoch: 1000 + i * 2, quote: 500 + (i % 2 === 0 ? 0.2 : -0.2) }));
    const sig1 = estimateShrunkSigma(ticks1s, "1HZ100V");
    const sig2 = estimateShrunkSigma(ticks2s, "R_100");
    expect(sig1.ready).toBe(true);
    expect(sig2.ready).toBe(true);
    expect(sig2.fastSigma).toBeLessThan(sig1.fastSigma);

    const doubleWin = computeScissorsSettledResult([
      { role: "onetouch", buyPrice: 0.35, collected: 0.78, won: true, earlySold: false },
      { role: "notouch", buyPrice: 0.35, collected: 0.48, won: true, earlySold: false },
    ]);
    expect(doubleWin.netPnl).toBe(0.56);
    expect(doubleWin.outcome).toBe("GOLDEN_DOUBLE_HARVEST");
    expect(buildScissorsCsv([])).toContain("Horizons (NT / OT)");
  });
});

describe("Four-Frontier Evolution: Strict Separation, Asymmetric Wings, Bellman Salvage & 10-Market Warming", () => {
  it("enforces strict spatial separation b_inner < b_outer (>=20 pips) and widens Golden 2x Zone II by >25%", () => {
    const spec = extractScissorsSpec("1HZ25V", [
      offer("NOTOUCH", "5t", "10t", "+0.40", 0.01, 0.35, "1HZ25V"),
      offer("ONETOUCH", "15s", "1d", "+0.40", 0.01, 0.35, "1HZ25V"),
    ])!;
    const strictPlan = buildScissorsGeometry({
      spec,
      sigmaRealized: 0.45,
      legStake: 0.35,
      preferredLongSec: "15s",
    })!;
    expect(strictPlan.innerOffset).toBeGreaterThanOrEqual(spec.pipSize * 20);
    expect(strictPlan.outerOffset).toBeGreaterThan(strictPlan.innerOffset);
    expect(strictPlan.separationRatio).toBeLessThan(0.9);

    const degenerateZones = computeScissorsZoneProbabilities(
      strictPlan.innerOffset,
      strictPlan.innerOffset,
      0.45,
      strictPlan.shortSecEq,
      strictPlan.longSecEq,
      1,
    );
    const strictZones = computeScissorsZoneProbabilities(
      strictPlan.innerOffset,
      strictPlan.outerOffset,
      0.45,
      strictPlan.shortSecEq,
      strictPlan.longSecEq,
      1,
    );
    expect(strictZones.pZeroLossImpossible).toBe(true);
    expect(strictZones.pZone2DoubleWin).toBeGreaterThan(degenerateZones.pZone2DoubleWin * 1.25);
  });

  it("locks both wings to $0.35 when sessionPnl <= 0 and unlocks asymmetric OT>NT / NT>OT sizing at >= +$0.70", () => {
    expect(
      sizeScissorsWings({
        sessionPnl: 0,
        baseStake: 0.5,
        minSymbolStake: 0.35,
        profitScaling: true,
        wingMode: "auto_asymmetric",
      }),
    ).toEqual({ otStake: 0.35, ntStake: 0.35, totalStake: 0.7, asymmetricActive: false });

    expect(
      sizeScissorsWings({
        sessionPnl: -0.65,
        baseStake: 0.5,
        minSymbolStake: 0.35,
        profitScaling: true,
        wingMode: "shield_heavy",
      }),
    ).toEqual({ otStake: 0.35, ntStake: 0.35, totalStake: 0.7, asymmetricActive: false });

    const greenBoost = sizeScissorsWings({
      sessionPnl: 1.45,
      baseStake: 0.35,
      minSymbolStake: 0.35,
      profitScaling: true,
      wingMode: "auto_asymmetric",
    });
    expect(greenBoost.otStake).toBe(0.45);
    expect(greenBoost.ntStake).toBe(0.35);
    expect(greenBoost.asymmetricActive).toBe(true);

    // Verify OT>NT asymmetric plan lifts total Green Rate above 50%
    const spec = extractScissorsSpec("1HZ75V", [
      offer("NOTOUCH", "5t", "10t", "+0.40", 0.01, 0.35, "1HZ75V"),
      offer("ONETOUCH", "15s", "1d", "+0.40", 0.01, 0.35, "1HZ75V"),
    ])!;
    const asymPlan = buildScissorsGeometry({
      spec,
      sigmaRealized: 0.5,
      legStake: greenBoost.ntStake,
      otStake: greenBoost.otStake,
      ntStake: greenBoost.ntStake,
      preferredLongSec: "15s",
    })!;
    const asymEval = evaluateScissorsQuotes(
      asymPlan,
      { ask: 0.45, payout: 0.82 },
      { ask: 0.35, payout: 0.45 },
    );
    expect(asymEval.winProbability).toBeGreaterThan(50);
    expect(asymEval.immunitySatisfied).toBe(true);

    const shieldHeavy = sizeScissorsWings({
      sessionPnl: 1.45,
      baseStake: 0.35,
      minSymbolStake: 0.35,
      profitScaling: true,
      wingMode: "shield_heavy",
    });
    expect(shieldHeavy.ntStake).toBeGreaterThan(shieldHeavy.otStake);
  });

  it("applies Bellman Phase-2 continuation: holds close hoverers (<=1.2σ√τ) and salvages stalled OT bids at t=T_short", () => {
    const closeHover = computePhase2ContinuationProb({
      spot: 1000.38,
      entrySpot: 1000,
      innerOffset: 0.65,
      polarity: 1,
      sigmaRealized: 0.12,
      remainingSeconds: 10,
      tickSeconds: 1,
    });
    expect(closeHover.zRemaining).toBeLessThan(1.2);
    expect(closeHover.pContinuation).toBeGreaterThan(0.35);

    const holdDecision = evaluateScissorsExit({
      shieldSettled: true,
      shieldWon: true,
      shieldCollected: 0.44,
      totalOutlay: 0.7,
      otAsk: 0.35,
      otPayout: 0.74,
      otBid: 0.28,
      otPeakBid: 0.31,
      otIsValidToSell: true,
      otIsSold: false,
      remainingTicks: 10,
      remainingSeconds: 10,
      spot: 1000.38,
      entrySpot: 1000,
      innerOffset: 0.65,
      polarity: 1,
      salvageEnabled: true,
      sigmaRealized: 0.12,
      tickSeconds: 1,
    });
    expect(holdDecision.action).toBe("hold");

    // Stalled/drifted slightly negative at t=5s (spot = 999.92 <= 1000, z_rem > 1.28) with salvageable $0.11 bid
    const bellmanSalvage = evaluateScissorsExit({
      shieldSettled: true,
      shieldWon: true,
      shieldCollected: 0.44,
      totalOutlay: 0.7,
      otAsk: 0.35,
      otPayout: 0.74,
      otBid: 0.11,
      otPeakBid: 0.22,
      otIsValidToSell: true,
      otIsSold: false,
      remainingTicks: 8,
      remainingSeconds: 8,
      spot: 999.92,
      entrySpot: 1000,
      innerOffset: 0.65,
      polarity: 1,
      salvageEnabled: true,
      sigmaRealized: 0.14,
      tickSeconds: 1,
    });
    expect(bellmanSalvage.action).toBe("sell_salvage");
  });

  it("interleaves 1HZ* and R_* seeding at 250ms with 100-tick history batches", () => {
    expect(SCISSORS_SEED_TICKS).toBe(100);
    expect(SCISSORS_STAGGER_MS).toBe(250);
    expect(SCISSORS_INTERLEAVED_SYMBOLS).toEqual([
      "1HZ10V",
      "R_10",
      "1HZ25V",
      "R_25",
      "1HZ50V",
      "R_50",
      "1HZ75V",
      "R_75",
      "1HZ100V",
      "R_100",
    ]);
  });
});
