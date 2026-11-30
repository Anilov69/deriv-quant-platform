import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ContractOffer, Tick } from "@/deriv";
import GapEnginePage from "@/pages/GapEnginePage";
import {
  buildGapAuditCsv,
  buildGapCandidatePlan,
  classifyGap,
  computeGapSessionMetrics,
  computeSessionRatchetFloor,
  computeTicketRatchetFloor,
  continuousFirstPassageTouchProb,
  discreteBgkTouchProb,
  estimateGapMicrostructure,
  evaluateGapMidFlightExit,
  evaluateGapQuote,
  extractGapCapabilities,
  GAP_BASE_STAKE,
  GAP_MAX_LOSS_CAP,
  GAP_SYMBOLS,
  gapSignal,
  invertImpliedStepSigma,
  mertonJumpProbability,
  nextStake,
  sanitizeGapBarrier,
  sizeGapProtectedStake,
} from "@/gap";

function buildTickSeries(startSpot: number, deltas: readonly number[], startEpoch = 1_700_000_000): Tick[] {
  const out: Tick[] = [{ epoch: startEpoch, quote: startSpot }];
  let cur = startSpot;
  for (let i = 0; i < deltas.length; i += 1) {
    cur = Number((cur + deltas[i]).toFixed(4));
    out.push({ epoch: startEpoch + i + 1, quote: cur });
  }
  return out;
}

function mockOffers(items: Array<Partial<ContractOffer> & { contractType: string }>): ContractOffer[] {
  return items.map((item) => ({
    contractType: item.contractType,
    contractCategory: item.contractCategory ?? "touchnotouch",
    minContractDuration: item.minContractDuration ?? "5t",
    maxContractDuration: item.maxContractDuration ?? "10t",
    expiryType: item.expiryType ?? "tick",
    barrier: item.barrier === undefined ? "+0.50" : item.barrier,
    defaultStake: item.defaultStake ?? 0.35,
    minContractStake: item.minContractStake ?? 0.35,
    pipSize: item.pipSize ?? 0.01,
    underlyingSymbol: item.underlyingSymbol ?? "1HZ100V",
  }));
}

describe("Page 01 — S-Tier Stochastic Tri-Gap Engine", () => {
  it("applies Broadie-Glasserman-Kou discrete barrier shift and inverts implied step volatility accurately", () => {
    const contTouch = continuousFirstPassageTouchProb(3.2, 1.0, 6);
    const bgkTouch = discreteBgkTouchProb(3.2, 1.0, 6);
    expect(bgkTouch).toBeGreaterThan(0);
    expect(bgkTouch).toBeLessThan(contTouch);

    // Merton 15s jump hazard at lambda = 3/hr = 1/1200 s^-1
    const pJump15 = mertonJumpProbability(15);
    expect(pJump15).toBeCloseTo(1 - Math.exp(-15 / 1200), 6);

    const caps = extractGapCapabilities(
      "1HZ100V",
      mockOffers([{ contractType: "NOTOUCH", minContractDuration: "5t", maxContractDuration: "10t", pipSize: 0.01 }]),
    );
    const calmDeltas = Array.from({ length: 35 }, (_, i) => (i % 2 === 0 ? 0.12 : -0.11));
    const micro = estimateGapMicrostructure(buildTickSeries(1000, calmDeltas), "1HZ100V", 24);
    expect(micro.ready).toBe(true);

    const plan = buildGapCandidatePlan({ micro, caps, stake: 0.35 })!;
    expect(plan.contractType).toBe("NOTOUCH");
    expect(plan.durationUnit).toBe("t");
    expect(plan.duration).toBeGreaterThanOrEqual(5);
    expect(plan.duration).toBeLessThanOrEqual(10);

    // Verify implied volatility bisection recovers known sigma on discrete BGK NOTOUCH
    const targetSigma = plan.sigmaAnchor * 1.25;
    const syntheticPImplied = 1 - discreteBgkTouchProb(plan.barrierOffset, targetSigma, plan.horizonSteps);
    const invertedSigma = invertImpliedStepSigma(plan, syntheticPImplied);
    expect(invertedSigma).toBeCloseTo(targetSigma, 2);
  });

  it("enforces N_0 >= 20 Bayesian shrinkage on both Bipower volatility and empirical win rates plus >= +5.0% EV gate", () => {
    // 1. Small sample noise vs N_0 = 24 prior anchor
    const noisyShort = buildTickSeries(1000, [3.0, -3.0, 3.0, -3.0, 3.0]);
    const microShort = estimateGapMicrostructure(noisyShort, "1HZ50V", 24);
    expect(microShort.ready).toBe(false);
    // Shrinkage pulls 5-step variance strongly toward sigmaAnchor rather than raw 3.0 RMS
    expect(microShort.sigmaShrunk).toBeLessThan(1.6);

    // 2. JD50 Bipower Variation scrubs a +28 pt Poisson jump while detecting ticksSinceJump
    const jdDeltas: number[] = Array.from({ length: 32 }, (_, i) => (i % 2 === 0 ? 0.08 : -0.075));
    jdDeltas.push(28.0); // Poisson jump at index 32
    jdDeltas.push(-0.06, 0.05, -0.04); // 3 calm ticks post-jump
    const jdMicro = estimateGapMicrostructure(buildTickSeries(5000, jdDeltas), "JD50", 24);
    expect(jdMicro.ready).toBe(true);
    expect(jdMicro.ticksSinceJump).toBe(3);
    expect(jdMicro.lastJumpSign).toBe(1);
    expect(jdMicro.sigmaShrunk).toBeLessThan(1.5); // Uncorrupted by the +28 jump!

    // 3. +5.0% Vig-Adjusted Net EV Gate & Beta-Binomial Posterior Shrinkage
    const jdCaps = extractGapCapabilities(
      "JD50",
      mockOffers([
        {
          contractType: "CALL",
          contractCategory: "callput",
          minContractDuration: "15s",
          maxContractDuration: "365d",
          barrier: "+1.20",
          pipSize: 0.01,
          underlyingSymbol: "JD50",
        },
      ]),
    );
    const jdPlan = buildGapCandidatePlan({ micro: jdMicro, caps: jdCaps, stake: 0.35 })!;
    expect(jdPlan.durationUnit).toBe("s");
    expect(jdPlan.duration).toBeGreaterThanOrEqual(15);
    expect(jdPlan.archetype).toBe("jump_skew_gap");

    // Unfavorable high-vig quote ($0.35 ask -> $0.37 payout => p_implied = 94.6%) must be blocked (< +5% EV)
    const badEval = evaluateGapQuote({
      plan: jdPlan,
      quote: { id: "q-bad", ask: 0.35, payout: 0.37 },
      minEvPct: 2.0, // Even if caller passes 2%, hard floor of +5.0% must hold!
    });
    expect(badEval.qualifies).toBe(false);

    // Rich post-jump implied-vol quote ($0.35 ask -> $0.50 payout => 1.428x) clears +5.0% EV gate
    const richEval = evaluateGapQuote({
      plan: jdPlan,
      quote: { id: "q-good", ask: 0.35, payout: 0.5 },
      regimeWins: 0,
      regimeTrials: 2, // 0/2 small-sample losses must NOT collapse pPosterior thanks to N_0 = 24 shrinkage
      minEvPct: 5.0,
    });
    expect(richEval.evPct).toBeGreaterThanOrEqual(5.0);
    expect(richEval.qualifies).toBe(true);
  });

  it("enforces Zero Martingale, $0.35 base stake, <= $0.70 cap, and instant snap-back when session P&L <= $0.00", () => {
    // Base stake at $0.00 session P&L
    const initial = sizeGapProtectedStake({
      sessionNetPnl: 0,
      profitScalingEnabled: true,
    });
    expect(initial.stake).toBe(GAP_BASE_STAKE);
    expect(initial.profitFundedUnlocked).toBe(false);

    // After consecutive losses (sessionNetPnl = -$1.05), NEVER increases stake above $0.35
    const afterLoss = sizeGapProtectedStake({
      sessionNetPnl: -1.05,
      profitScalingEnabled: true,
      lastOutcomeWasLoss: true,
    });
    expect(afterLoss.stake).toBe(0.35);

    // Small positive profit (+$0.14 < +$0.70 cushion) MUST stay locked at $0.35 so one loss never flips session red
    const tinyWin = sizeGapProtectedStake({
      sessionNetPnl: 0.14,
      profitScalingEnabled: true,
      pPosterior: 0.89,
      netMultiple: 1.4,
    });
    expect(tinyWin.stake).toBe(0.35);
    expect(tinyWin.profitFundedUnlocked).toBe(false);

    // Positive session profit >= +$0.70 (+$1.20) unlocks Quarter-Kelly scaling bounded by realized profit & <= $0.70 cap
    const inProfit = sizeGapProtectedStake({
      sessionNetPnl: 1.2,
      profitScalingEnabled: true,
      pPosterior: 0.89,
      netMultiple: 1.28,
    });
    expect(inProfit.stake).toBeGreaterThanOrEqual(0.35);
    expect(inProfit.stake).toBeLessThanOrEqual(GAP_MAX_LOSS_CAP);

    // Huge session profit (+$50.00) still strictly respects the hard <= $0.70 round risk cap
    const capped = sizeGapProtectedStake({
      sessionNetPnl: 50,
      profitScalingEnabled: true,
      pPosterior: 0.92,
      netMultiple: 1.4,
    });
    expect(capped.stake).toBe(0.7);
    expect(capped.worstCaseLossCap).toBeLessThanOrEqual(0.7);

    // Any drop back to $0.00 or -$0.01 immediately snaps stake back to $0.35
    const snappedZero = sizeGapProtectedStake({
      sessionNetPnl: 0,
      profitScalingEnabled: true,
      pPosterior: 0.92,
      netMultiple: 1.4,
    });
    expect(snappedZero.stake).toBe(0.35);
  });

  it("enforces Final-Tick Guard and harvests >= 60% max net profit or structural barrier invalidation", () => {
    // 1. Final-Tick Guard blocks resale when remainingTicks <= 1 even if profit is 90%!
    const blockedFinalTick = evaluateGapMidFlightExit({
      contractType: "NOTOUCH",
      duration: 6,
      durationUnit: "t",
      buyPrice: 0.35,
      payout: 0.45,
      bidPrice: 0.44,
      peakBidPrice: 0.44,
      isValidToSell: true,
      isSold: false,
      sellInFlight: false,
      remainingTicks: 1,
      remainingSeconds: 1,
      entrySpot: 1000,
      currentSpot: 999,
      barrierOffset: 2.0,
      barrierSign: "+",
      targetHarvestPct: 60,
    });
    expect(blockedFinalTick.shouldSell).toBe(false);
    expect(blockedFinalTick.trigger).toBe("final_tick_guard");

    // 2. Blocks resale when is_valid_to_sell !== 1 (false)
    const blockedInvalid = evaluateGapMidFlightExit({
      contractType: "NOTOUCH",
      duration: 6,
      durationUnit: "t",
      buyPrice: 0.35,
      payout: 0.45,
      bidPrice: 0.44,
      peakBidPrice: 0.44,
      isValidToSell: false,
      isSold: false,
      sellInFlight: false,
      remainingTicks: 4,
      remainingSeconds: 4,
      entrySpot: 1000,
      currentSpot: 999,
      barrierOffset: 2.0,
      barrierSign: "+",
      targetHarvestPct: 60,
    });
    expect(blockedInvalid.shouldSell).toBe(false);

    // 3. Harvests early when bidPrice captures >= 62% of max net profit with remainingTicks = 3
    const harvested = evaluateGapMidFlightExit({
      contractType: "NOTOUCH",
      duration: 6,
      durationUnit: "t",
      buyPrice: 0.35,
      payout: 0.55, // maxNet = $0.20
      bidPrice: 0.48, // liveNet = +$0.13 => 65% capture >= 62%
      peakBidPrice: 0.48,
      isValidToSell: true,
      isSold: false,
      sellInFlight: false,
      remainingTicks: 3,
      remainingSeconds: 3,
      entrySpot: 1000,
      currentSpot: 999.2,
      barrierOffset: 2.0,
      barrierSign: "+",
      targetHarvestPct: 62,
    });
    expect(harvested.shouldSell).toBe(true);
    expect(harvested.trigger).toBe("theta_target_harvest");

    // 4. Salvages residual bid on structural barrier crowding (spot within 25% of +2.00 barrier)
    const salvaged = evaluateGapMidFlightExit({
      contractType: "NOTOUCH",
      duration: 15,
      durationUnit: "s",
      buyPrice: 0.35,
      payout: 0.46,
      bidPrice: 0.14, // 40% of stake still recoverable
      peakBidPrice: 0.36,
      isValidToSell: true,
      isSold: false,
      sellInFlight: false,
      remainingTicks: 8,
      remainingSeconds: 8,
      entrySpot: 1000,
      currentSpot: 1001.55, // barrier at 1002.00 => remaining cushion 0.45 <= 0.36 * 2.0
      barrierOffset: 2.0,
      barrierSign: "+",
    });
    expect(salvaged.shouldSell).toBe(true);
    expect(salvaged.trigger).toBe("structural_invalidation");
  });

  it("formats barriers cleanly, computes Profit Factor / Max Drawdown, exports CSV, and renders 10-market SSR UI", () => {
    const cleanNeg = sanitizeGapBarrier(-0.005, 0.01, "-", 20);
    expect(cleanNeg).toEqual({ barrier: "-0.20", offset: 0.2 });

    const metrics = computeGapSessionMetrics([0.12, 0.14, -0.35, 0.22, 0.18, 0.15]);
    expect(metrics.wins).toBe(5);
    expect(metrics.losses).toBe(1);
    expect(metrics.netPnl).toBe(0.46);
    expect(metrics.maxDrawdown).toBe(0.35);
    expect(metrics.profitFactor).toBeGreaterThan(2.0);

    const csv = buildGapAuditCsv([
      {
        id: 1,
        timestampIso: "2026-11-29T19:20:00.000Z",
        event: "EARLY_HARVEST",
        symbol: "1HZ100V",
        archetype: "IV Surface + BGK Discrete Gap",
        contractType: "NOTOUCH",
        durationLabel: "6t",
        barrier: "+1.45",
        stake: 0.35,
        payoutOrBid: 0.44,
        profit: 0.09,
        evPct: 7.4,
        volGapPct: 14.2,
        note: 'Locked "65%" profit',
      },
    ]);
    expect(csv).toContain("timestamp_iso,event,symbol");
    expect(csv).toContain('"Locked ""65%"" profit"');

    // SSR render verification for mobile-first institutional UI & all 10 target symbols
    const html = renderToStaticMarkup(
      createElement(GapEnginePage, {
        sessionRef: { current: null },
        connected: false,
        symbols: [],
        accounts: [],
        accountId: "",
        accountKind: "demo",
        balance: 13.0,
        currency: "USD",
        onConnect: () => undefined,
        onAccountChange: () => undefined,
        onNotice: () => undefined,
        bindContractListener: () => undefined,
      }),
    );
    expect(html).toContain("THE STOCHASTIC TRI-GAP ENGINE");
    expect(html).toContain("AUTO-EXEC: PAUSED");
    expect(html).toContain("FLATTEN ALL");
    expect(html).toContain("Export CSV");
    for (const sym of GAP_SYMBOLS) {
      expect(html).toContain(sym);
    }
  });

  it("preserves legacy micro-tick gap & stake helpers for backwards compatibility", () => {
    const stats = classifyGap([1, 2, 2, 1, 3, 3], 6);
    expect(stats).toMatchObject({ up: 2, flat: 2, down: 1, total: 5, gapPp: 20, leader: "up", ready: true });
    expect(gapSignal(stats, "momentum", 10).side).toBe("CALL");
    expect(nextStake({ mode: "off", baseStake: 0.35, multiplier: 2, lastStake: 0.35, payout: 0.68, cumulativeLoss: 0.35 })).toBe(0.35);
  });

  it("rejects 1d daily JD* barrier offers, falls back to 15s intraday JD* skew, and escalates 1HZ* NOTOUCH horizons so all 4 modes qualify", () => {
    // 1. Live Deriv JD* reality: NOTOUCH & Higher/Lower are "1d" daily, while plain Rise/Fall CALL/PUT is "15s"-"365d"
    const liveJdOffers = mockOffers([
      {
        contractType: "NOTOUCH",
        minContractDuration: "1d",
        maxContractDuration: "365d",
        barrier: "+42.50",
        underlyingSymbol: "JD75",
      },
      {
        contractType: "CALL",
        contractCategory: "callput",
        minContractDuration: "1d",
        maxContractDuration: "365d",
        barrier: "+18.00",
        underlyingSymbol: "JD75",
      },
      {
        contractType: "CALL",
        contractCategory: "callput",
        minContractDuration: "15s",
        maxContractDuration: "365d",
        // Real Deriv contracts_for sends unsigned absolute spot price (e.g. "89344.51") on Rise/Fall!
        barrier: "89344.51",
        underlyingSymbol: "JD75",
      },
      {
        contractType: "PUT",
        contractCategory: "callput",
        minContractDuration: "15s",
        maxContractDuration: "365d",
        barrier: "89344.51",
        underlyingSymbol: "JD75",
      },
    ]);

    const jdCaps = extractGapCapabilities("JD75", liveJdOffers);
    // Must NEVER convert "1d" into 86400s!
    expect(jdCaps.notouchSec).toBeNull();
    expect(jdCaps.barrierCallPutSec).toBeNull();
    expect(jdCaps.plainCallPutSec).not.toBeNull();
    expect(jdCaps.plainCallPutSec?.min).toBe(15);

    // Post-jump JD75 tape -> builds 15s PUT recoil skew plan and qualifies at $0.35 -> $0.68 (1.943x)
    const jdDeltas: number[] = Array.from({ length: 30 }, (_, i) => (i % 2 === 0 ? 0.4 : -0.38));
    jdDeltas.push(65.0, -0.3, 0.2); // Upward Poisson jump 2 ticks ago
    const jdMicro = estimateGapMicrostructure(buildTickSeries(40_000, jdDeltas), "JD75", 20);
    const jdPlan = buildGapCandidatePlan({
      micro: jdMicro,
      caps: jdCaps,
      stake: 0.35,
      filterMode: "jump_skew_gap",
    })!;
    expect(jdPlan).not.toBeNull();
    expect(jdPlan.duration).toBe(15);
    expect(jdPlan.durationUnit).toBe("s");
    expect(jdPlan.contractType).toBe("PUT");

    const jdVal = evaluateGapQuote({
      plan: jdPlan,
      quote: { id: "jd-15s", ask: 0.35, payout: 0.68 },
      minEvPct: 5.0,
    });
    expect(jdVal.evPct).toBeGreaterThanOrEqual(5.0);
    expect(jdVal.qualifies).toBe(true);

    // 2. Live Deriv 1HZ25V reality: +80.88 minimum barrier floor on 8t vs escalating to horizonTier = 2 (15s) / 3 (20s)
    const volOffers = mockOffers([
      { contractType: "NOTOUCH", minContractDuration: "5t", maxContractDuration: "10t", underlyingSymbol: "1HZ25V" },
      { contractType: "NOTOUCH", minContractDuration: "15s", maxContractDuration: "365d", underlyingSymbol: "1HZ25V" },
      { contractType: "ONETOUCH", minContractDuration: "5t", maxContractDuration: "10t", underlyingSymbol: "1HZ25V" },
    ]);
    const volCaps = extractGapCapabilities("1HZ25V", volOffers);
    expect(volCaps.notouchTick?.min).toBe(5);
    expect(volCaps.notouchSec?.min).toBe(15);

    const calmVolDeltas = Array.from({ length: 32 }, (_, i) => (i % 2 === 0 ? 13.5 : -13.2));
    const volMicro = estimateGapMicrostructure(buildTickSeries(450_000, calmVolDeltas), "1HZ25V", 20);

    // Prioritizes resellable 15s intraday NOTOUCH (Tier 0 = 15s, Tier 1 = 20s) when notouchSec is offered!
    const tier0Plan = buildGapCandidatePlan({
      micro: volMicro,
      caps: volCaps,
      stake: 0.35,
      filterMode: "surface_iv_gap",
      minBarrierFloor: 80.88,
      horizonTier: 0,
    })!;
    expect(tier0Plan.duration).toBe(15);
    expect(tier0Plan.durationUnit).toBe("s");

    const tier1Plan = buildGapCandidatePlan({
      micro: volMicro,
      caps: volCaps,
      stake: 0.35,
      filterMode: "surface_iv_gap",
      minBarrierFloor: 80.88,
      horizonTier: 1,
    })!;
    expect(tier1Plan.duration).toBe(20);
    expect(tier1Plan.durationUnit).toBe("s");

    // At 20s resellable NOTOUCH with +80.88 barrier ($0.35 -> $0.49), BGK + mid-flight salvage clears >= +5% EV!
    const tier1Val = evaluateGapQuote({
      plan: tier1Plan,
      quote: { id: "nt-20s", ask: 0.35, payout: 0.49 },
      minEvPct: 5.0,
    });
    expect(tier1Val.evPct).toBeGreaterThanOrEqual(5.0);
    expect(tier1Val.qualifies).toBe(true);
  });

  it("banks +$0.30 on a +$0.40 reversal via High-Water-Mark Ratchet WITHOUT capping +$1.20 ONETOUCH runners", () => {
    // 1. Ticket Ratchet floors at key high-water marks
    expect(computeTicketRatchetFloor(0.1)).toBeNull();
    expect(computeTicketRatchetFloor(0.2)).toBe(0.11); // micro-win floor
    expect(computeTicketRatchetFloor(0.4)).toBe(0.3); // +$0.40 peak locks exact +$0.30 floor!
    expect(computeTicketRatchetFloor(0.9)).toBe(0.74); // +$0.90 peak locks +$0.74 floor

    // 2. Rising ONETOUCH runner ($0.35 buy -> $1.55 payout => +$1.20 maxNet):
    // At +$0.85 live profit (70.8% of maxNet, making fresh highs: peak = live = $1.20 bid),
    // MUST NOT sell early — stays uncapped so barrier touch secures full +$1.20!
    const risingRunner = evaluateGapMidFlightExit({
      contractType: "ONETOUCH",
      duration: 15,
      durationUnit: "s",
      buyPrice: 0.35,
      payout: 1.55, // maxNet = +$1.20
      bidPrice: 1.2, // liveNet = +$0.85 (70.8% > 60%, still rising at peak!)
      peakBidPrice: 1.2,
      isValidToSell: true,
      isSold: false,
      sellInFlight: false,
      remainingTicks: 9,
      remainingSeconds: 9,
      entrySpot: 1000,
      currentSpot: 1001.5,
      barrierOffset: 2.0,
      barrierSign: "+",
      targetHarvestPct: 60,
    });
    expect(risingRunner.shouldSell).toBe(false);

    // 3. Reversing +$0.40 ONETOUCH ticket ($0.35 buy, peaked at $0.75 = +$0.40, pulls back to $0.65 = +$0.30):
    // Ratchet fires immediately and banks +$0.30 before it can ever turn into a -$0.35 loss!
    const reversingForty = evaluateGapMidFlightExit({
      contractType: "ONETOUCH",
      duration: 15,
      durationUnit: "s",
      buyPrice: 0.35,
      payout: 1.55,
      bidPrice: 0.65, // liveNet = +$0.30 <= ratchetFloor (+$0.30)
      peakBidPrice: 0.75, // peakNet = +$0.40
      isValidToSell: true,
      isSold: false,
      sellInFlight: false,
      remainingTicks: 8,
      remainingSeconds: 8,
      entrySpot: 1000,
      currentSpot: 1000.8,
      barrierOffset: 2.0,
      barrierSign: "+",
      targetHarvestPct: 60,
    });
    expect(reversingForty.shouldSell).toBe(true);
    expect(reversingForty.trigger).toBe("trailing_profit_lock");

    // 4. Session-Level High-Water-Mark Ratchet locks +$0.30 at +$0.40 peak and scales to +$0.82 at +$1.20 peak
    expect(computeSessionRatchetFloor(0.25, 0)).toBeNull();
    expect(computeSessionRatchetFloor(0.4, 0)).toBe(0.3);
    expect(computeSessionRatchetFloor(1.2, 0)).toBe(0.82);
  });
});
