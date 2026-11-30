import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import App from "@/App";
import ApexSymphonyPage from "@/pages/ApexSymphonyPage";
import type { ContractOffer, Quote, Tick } from "@/deriv";
import {
  APEX_BASE_STAKE,
  APEX_HOUSE_CANNON_UNLOCK_USD,
  APEX_INTERLEAVED_SYMBOLS,
  APEX_SYMBOLS,
  APEX_UNIVERSE,
  apexDiscreteTouchProb,
  apexMertonJumpProb,
  apexVarianceRatioHurst,
  buildApexAuditCsv,
  buildApexBlueprint,
  computeApexDigitState,
  computeApexPhaseState,
  computeApexSessionRatchetFloor,
  computeApexSessionSummary,
  computeApexTicketRatchetFloor,
  evaluateApexBlueprintQuotes,
  evaluateApexLegExit,
  extractApexCapabilities,
  normalCdf,
  sanitizeApexBarrier,
} from "@/utils/apexSymphonyMath";

function makeTicksFromSteps(startQuote: number, steps: readonly number[], stepSec = 1): Tick[] {
  const out: Tick[] = [{ epoch: 1_700_000_000, quote: startQuote }];
  let q = startQuote;
  for (let i = 0; i < steps.length; i += 1) {
    q = Number((q + steps[i]).toFixed(4));
    out.push({ epoch: 1_700_000_000 + (i + 1) * stepSec, quote: q });
  }
  return out;
}

const VOL_FULL_OFFERS: ContractOffer[] = [
  {
    contractType: "NOTOUCH",
    contractCategory: "touch",
    expiryType: "intraday",
    minContractDuration: "15s",
    maxContractDuration: "300s",
    barrier: "+1.40",
    minContractStake: 0.35,
    defaultStake: 0.35,
    pipSize: 0.01,
    underlyingSymbol: "1HZ100V",
  },
  {
    contractType: "ONETOUCH",
    contractCategory: "touch",
    expiryType: "intraday",
    minContractDuration: "15s",
    maxContractDuration: "300s",
    barrier: "+1.10",
    minContractStake: 0.35,
    defaultStake: 0.35,
    pipSize: 0.01,
    underlyingSymbol: "1HZ100V",
  },
  {
    contractType: "DIGITOVER",
    contractCategory: "digits",
    expiryType: "tick",
    minContractDuration: "1t",
    maxContractDuration: "10t",
    barrier: "2",
    minContractStake: 0.35,
    defaultStake: 0.35,
    pipSize: 0.01,
    underlyingSymbol: "1HZ100V",
  },
  {
    contractType: "DIGITMATCH",
    contractCategory: "digits",
    expiryType: "tick",
    minContractDuration: "1t",
    maxContractDuration: "10t",
    barrier: "6",
    minContractStake: 0.35,
    defaultStake: 0.35,
    pipSize: 0.01,
    underlyingSymbol: "1HZ100V",
  },
  {
    contractType: "ACCU",
    contractCategory: "accumulator",
    expiryType: "tick",
    minContractDuration: "1t",
    maxContractDuration: "100t",
    barrier: null,
    minContractStake: 1.0,
    defaultStake: 1.0,
    pipSize: 0.01,
    underlyingSymbol: "1HZ100V",
  },
];

const JD75_OFFERS: ContractOffer[] = [
  // Daily-only NOTOUCH / ONETOUCH on Jump Indices must be rejected for intraday execution
  {
    contractType: "NOTOUCH",
    contractCategory: "touch",
    expiryType: "daily",
    minContractDuration: "1d",
    maxContractDuration: "365d",
    barrier: "+220.00",
    minContractStake: 0.35,
    defaultStake: 0.35,
    pipSize: 0.01,
    underlyingSymbol: "JD75",
  },
  // Rise/Fall CALL with unsigned absolute spot string ("89344.51") — must NOT be treated as a relative offset
  {
    contractType: "CALL",
    contractCategory: "callput",
    expiryType: "intraday",
    minContractDuration: "15s",
    maxContractDuration: "3600s",
    barrier: "89344.51",
    minContractStake: 0.35,
    defaultStake: 0.35,
    pipSize: 0.01,
    underlyingSymbol: "JD75",
  },
  {
    contractType: "PUT",
    contractCategory: "callput",
    expiryType: "intraday",
    minContractDuration: "15s",
    maxContractDuration: "3600s",
    barrier: "89344.51",
    minContractStake: 0.35,
    defaultStake: 0.35,
    pipSize: 0.01,
    underlyingSymbol: "JD75",
  },
];

describe("Page 11 — Apex Symphony Mathematical Synthesis & Primitives", () => {
  it("defines a 12-symbol multi-physics universe interleaved across vol1s, vol2s, and jump", () => {
    expect(APEX_UNIVERSE).toHaveLength(12);
    expect(new Set(APEX_INTERLEAVED_SYMBOLS)).toEqual(new Set(APEX_SYMBOLS));
    expect(APEX_UNIVERSE.some((m) => m.family === "vol1s")).toBe(true);
    expect(APEX_UNIVERSE.some((m) => m.family === "vol2s")).toBe(true);
    expect(APEX_UNIVERSE.some((m) => m.family === "jump")).toBe(true);
    expect(APEX_BASE_STAKE).toBe(0.35);
    expect(APEX_HOUSE_CANNON_UNLOCK_USD).toBe(0.75);
  });

  it("validates Gaussian CDF, BGK discrete first-passage monotonicity, Merton hazard, and VR Hurst", () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
    expect(normalCdf(1.96) + normalCdf(-1.96)).toBeCloseTo(1, 5);

    const pNear = apexDiscreteTouchProb(0.8, 0.35, 15);
    const pFar = apexDiscreteTouchProb(1.6, 0.35, 15);
    const pLonger = apexDiscreteTouchProb(0.8, 0.35, 30);
    expect(pNear).toBeGreaterThan(pFar);
    expect(pLonger).toBeGreaterThan(pNear);

    // 15s Merton jump hazard at 3 jumps/hour (lambda = 1/1200 s^-1) = 1 - exp(-15/1200) ~= 1.242%
    expect(apexMertonJumpProb(15)).toBeCloseTo(1 - Math.exp(-15 / 1200), 5);

    const persistentPath = Array.from({ length: 30 }, (_, i) => 1000 + i * 0.45 + (i % 2 === 0 ? 0.05 : -0.02));
    const alternatingPath = Array.from({ length: 30 }, (_, i) => 1000 + (i % 2 === 0 ? 0.5 : -0.5));
    expect(apexVarianceRatioHurst(persistentPath, 4)).toBeGreaterThan(0.55);
    expect(apexVarianceRatioHurst(alternatingPath, 4)).toBeLessThan(0.42);
  });

  it("extracts Shannon digit entropy and strictly distinct shielded match digits inside OVER 2 / UNDER 7", () => {
    const quotes: number[] = [];
    for (let i = 0; i < 60; i += 1) {
      // Cycle across digits 0,1,2,3,4,5,7,8,9 while starving digit 6 -> digit 6 has max drought!
      const d = [0, 1, 2, 3, 4, 5, 7, 8, 9][i % 9];
      quotes.push(Number((500 + i * 0.1 + d * 0.01).toFixed(2)));
    }
    const ds = computeApexDigitState(quotes, 0.01);
    expect(ds.entropyBits).toBeGreaterThan(3.0);
    expect(ds.cleanDispersion).toBe(true);
    // Digit 6 is inside both {3..9} (OVER 2) and {0..6} (UNDER 7) and has longest drought (60 ticks)
    expect(ds.bestShieldedMatchDigitOver2).toBe(6);
    expect(ds.bestShieldedMatchDigitUnder7).toBe(6);
    expect(ds.bestShieldedMatchDigitOver2).toBeGreaterThan(2);
    expect(ds.bestShieldedMatchDigitUnder7).toBeLessThan(7);
  });

  it("scrubs compound Poisson jumps via Bipower Variation + N0=24 Bayesian shrinkage on JD75", () => {
    const steps: number[] = Array.from({ length: 40 }, (_, i) => (i % 2 === 0 ? 0.42 : -0.39));
    // Inject a massive +16.00 upward Poisson jump 3 ticks before the end
    steps[36] = 16.0;
    const ticks = makeTicksFromSteps(89_300, steps, 1);
    const phase = computeApexPhaseState(ticks, "JD75", 0.01);

    expect(phase.ready).toBe(true);
    expect(phase.ticksSinceJump).toBe(3);
    expect(phase.lastJumpSign).toBe(1);
    expect(phase.jumpSizeSigma).toBeGreaterThan(10);
    // Jump-scrubbed Bipower + N0=24 shrinkage prevents the 16-pt jump from blowing up diffusive sigmaShrunk
    expect(phase.sigmaShrunk).toBeLessThan(1.0);
  });

  it("enforces strict broker capability rules (rejects 1d barriers & ignores unsigned spot strings)", () => {
    const jdCaps = extractApexCapabilities("JD75", JD75_OFFERS);
    expect(jdCaps.notouchSec).toBeNull();
    expect(jdCaps.onetouchSec).toBeNull();
    expect(jdCaps.intradayCallPutSec).not.toBeNull();
    expect(jdCaps.intradayCallPutSec?.minSec).toBe(15);

    const volCaps = extractApexCapabilities("1HZ100V", VOL_FULL_OFFERS);
    expect(volCaps.notouchSec?.minSec).toBe(15);
    expect(volCaps.onetouchSec?.minSec).toBe(15);
    expect(volCaps.digitOverUnderAvailable).toBe(true);
    expect(volCaps.digitMatchAvailable).toBe(true);
    expect(volCaps.accuAvailable).toBe(true);
    expect(volCaps.accuMinStake).toBe(1.0);

    const bar = sanitizeApexBarrier(1.236, 0.01, -1, 20, 1.5);
    expect(bar.barrier).toBe("-1.50");
    expect(bar.offset).toBe(1.5);
  });
});

describe("Page 11 — All 4 Cross-Physics Topologies (Ω-1, Ω-2, Ω-3, Ω-4)", () => {
  const volCaps = extractApexCapabilities("1HZ100V", VOL_FULL_OFFERS);
  const jdCaps = extractApexCapabilities("JD75", JD75_OFFERS);

  it("Ω-1 (Subordinate Zero-Double-Loss Corridor): proves 0% double-loss geometry & Golden 2x EV", () => {
    const calmSteps: number[] = Array.from({ length: 45 }, (_, i) => (i % 2 === 0 ? 0.28 : -0.25));
    const phase = computeApexPhaseState(makeTicksFromSteps(1250, calmSteps, 1), "1HZ100V", 0.01);

    const bp = buildApexBlueprint({
      phase,
      caps: volCaps,
      sessionNetPnl: 0,
      topologyFilter: "subordinate_scissors",
    });
    expect(bp).not.toBeNull();
    expect(bp!.topology).toBe("subordinate_scissors");
    expect(bp!.legs).toHaveLength(2);
    expect(bp!.legs[0].contractType).toBe("NOTOUCH");
    expect(bp!.legs[1].contractType).toBe("ONETOUCH");
    // Strict spatial-temporal subordination: b_inner < b_outer and T_short < T_long
    expect(bp!.innerOffset).toBeLessThan(bp!.outerOffset);
    expect(bp!.shortHorizonSec).toBe(15);
    expect(bp!.longHorizonSec).toBe(30);
    expect(bp!.houseMoneyFunded).toBe(false);

    // Escalated horizon tier check
    const bpTier2 = buildApexBlueprint({
      phase,
      caps: volCaps,
      sessionNetPnl: 0,
      topologyFilter: "subordinate_scissors",
      horizonTier: 2,
    });
    expect(bpTier2!.shortHorizonSec).toBe(25);
    expect(bpTier2!.longHorizonSec).toBe(50);

    // Quote valuation where Wing Payout ($0.76) >= Total Ask ($0.70) => 0% double-loss guaranteed!
    const quotes: Quote[] = [
      { id: "q-nt", ask: 0.35, payout: 0.56 },
      { id: "q-ot", ask: 0.35, payout: 0.78 },
    ];
    const val = evaluateApexBlueprintQuotes({ blueprint: bp!, quotes, minEvPct: 3.5 });
    expect(val).not.toBeNull();
    expect(val!.zeroDoubleLossGuaranteed).toBe(true);
    expect(val!.shieldOrSaveNet).toBeCloseTo(0.08, 2); // Early surge wins ONETOUCH: $0.78 - $0.70 = +$0.08!
    expect(val!.bestCaseNet).toBeCloseTo(0.64, 2); // Golden 2x wins BOTH: $0.56 + $0.78 - $0.70 = +$0.64!
  });

  it("Ω-2 (Cross-Physics Hybrid Smash): couples 15s ONETOUCH with 1t 70% low-vig Digit Subsidy", () => {
    const baseSteps: number[] = Array.from({ length: 35 }, (_, i) =>
      i % 2 === 0 ? 0.21 + (i % 5) * 0.01 : -(0.19 + (i % 4) * 0.01),
    );
    // Fast directional volatility burst over final 8 ticks
    const burstSteps = [0.45, 0.52, 0.48, -0.11, 0.56, 0.61, 0.54, 0.59];
    const phase = computeApexPhaseState(
      makeTicksFromSteps(1500, [...baseSteps, ...burstSteps], 1),
      "1HZ100V",
      0.01,
    );

    const bp = buildApexBlueprint({
      phase,
      caps: volCaps,
      sessionNetPnl: 0.15,
      topologyFilter: "auto",
    });
    expect(bp).not.toBeNull();
    expect(bp!.topology).toBe("hybrid_cross_smash");
    expect(bp!.legs[0].contractType).toBe("ONETOUCH");
    expect(bp!.legs[0].resellable).toBe(true);
    expect(bp!.legs[1].contractType).toBe("DIGITOVER");
    expect(bp!.legs[1].barrier).toBe("2");

    const val = evaluateApexBlueprintQuotes({
      blueprint: bp!,
      quotes: [
        { id: "q-ot", ask: 0.35, payout: 0.88 },
        { id: "q-dg", ask: 0.35, payout: 0.49 },
      ],
      minEvPct: 3.5,
    });
    expect(val).not.toBeNull();
    expect(val!.totalAsk).toBe(0.7);
    expect(val!.bestCaseNet).toBeCloseTo(0.67, 2);
    expect(val!.evPct).toBeGreaterThan(3.5);
    expect(val!.qualifies).toBe(true);
  });

  it("Ω-3 (Merton Post-Shock Skew): routes >=15s resellable intraday recoil contract on JD75", () => {
    const steps: number[] = Array.from({ length: 42 }, (_, i) => (i % 2 === 0 ? 0.38 : -0.36));
    steps[39] = 14.5; // Upward jump -> post-shock liquidity recoil selects PUT
    const phase = computeApexPhaseState(makeTicksFromSteps(89_200, steps, 1), "JD75", 0.01);

    const bp = buildApexBlueprint({
      phase,
      caps: jdCaps,
      sessionNetPnl: 0,
      topologyFilter: "auto",
    });
    expect(bp).not.toBeNull();
    expect(bp!.topology).toBe("merton_jump_skew");
    expect(bp!.legs).toHaveLength(1);
    expect(bp!.legs[0].contractType).toBe("PUT");
    expect(bp!.legs[0].duration).toBe(15);
    expect(bp!.legs[0].durationUnit).toBe("s");
    expect(bp!.legs[0].barrier).toBeUndefined();
    expect(bp!.legs[0].resellable).toBe(true);

    const val = evaluateApexBlueprintQuotes({
      blueprint: bp!,
      quotes: [{ id: "q-jd", ask: 0.35, payout: 0.68 }],
      minEvPct: 3.5,
    });
    expect(val).not.toBeNull();
    expect(val!.evPct).toBeGreaterThan(3.5);
    expect(val!.qualifies).toBe(true);
  });

  it("Ω-4 (House-Money Quantum Vault Cannon): strictly locked < +$0.75, unlocks 9.09x Match & ACCU from profit only", () => {
    const calmSteps: number[] = Array.from({ length: 50 }, (_, i) =>
      i % 2 === 0 ? 0.23 + (i % 7) * 0.01 : -(0.21 + (i % 5) * 0.01),
    );
    const phase = computeApexPhaseState(makeTicksFromSteps(2100, calmSteps, 1), "1HZ50V", 0.01);

    // 1. Principal Fortress: MUST refuse Ω-4 when sessionNetPnl < +$0.75 (Zero Martingale, 100% principal shield)
    const lockedAtZero = buildApexBlueprint({
      phase,
      caps: volCaps,
      sessionNetPnl: 0,
      topologyFilter: "quantum_house_cannon",
    });
    const lockedInDrawdown = buildApexBlueprint({
      phase,
      caps: volCaps,
      sessionNetPnl: -0.7,
      topologyFilter: "quantum_house_cannon",
    });
    expect(lockedAtZero).toBeNull();
    expect(lockedInDrawdown).toBeNull();

    // 2. At +$0.85 realized session profit, unlocks Ω-4B (70%-Insured 9.09x DIGITMATCH Burst)
    const bpMatch = buildApexBlueprint({
      phase,
      caps: volCaps,
      sessionNetPnl: 0.85,
      topologyFilter: "auto",
    });
    expect(bpMatch).not.toBeNull();
    expect(bpMatch!.topology).toBe("quantum_house_cannon");
    expect(bpMatch!.topologyCode).toBe("Ω-4B");
    expect(bpMatch!.houseMoneyFunded).toBe(true);
    expect(bpMatch!.totalStake).toBe(0.7);
    expect(bpMatch!.legs[0].contractType).toBe("DIGITMATCH");
    expect(bpMatch!.legs[1].contractType === "DIGITOVER" || bpMatch!.legs[1].contractType === "DIGITUNDER").toBe(true);

    const valMatch = evaluateApexBlueprintQuotes({
      blueprint: bpMatch!,
      quotes: [
        { id: "q-m", ask: 0.35, payout: 3.18 },
        { id: "q-s", ask: 0.35, payout: 0.49 },
      ],
    });
    expect(valMatch).not.toBeNull();
    expect(valMatch!.bestCaseNet).toBeCloseTo(2.97, 2); // +$2.97 jackpot on 1-tick match!
    expect(valMatch!.shieldOrSaveNet).toBeCloseTo(-0.21, 2); // 70% shielded cost is only -$0.21
    expect(valMatch!.qualifies).toBe(true);

    // 3. At +$1.50 calm realized session profit, unlocks Ω-4A (ACCU Quantum Compounder)
    const calmTailSteps = [...calmSteps, 0.08, -0.07, 0.06, -0.07, 0.05, -0.06, 0.07, -0.05, 0.06, -0.06];
    const veryCalmPhase = computeApexPhaseState(makeTicksFromSteps(2100, calmTailSteps, 1), "1HZ50V", 0.01);
    const bpAccu = buildApexBlueprint({
      phase: veryCalmPhase,
      caps: volCaps,
      sessionNetPnl: 1.5,
      topologyFilter: "auto",
    });
    expect(bpAccu).not.toBeNull();
    expect(bpAccu!.topologyCode).toBe("Ω-4A");
    expect(bpAccu!.legs[0].contractType).toBe("ACCU");
    expect(bpAccu!.houseMoneyFunded).toBe(true);
  });
});

describe("Page 11 — Optimal-Stopping Exit Controller & Uncapped High-Water-Mark Ratchet", () => {
  it("computes progressive per-ticket and session high-water-mark ratchet floors", () => {
    expect(computeApexTicketRatchetFloor(0.08)).toBeNull();
    expect(computeApexTicketRatchetFloor(0.2)).toBeCloseTo(0.11, 2);
    expect(computeApexTicketRatchetFloor(0.4)).toBeCloseTo(0.3, 2);
    expect(computeApexTicketRatchetFloor(1.2)).toBeCloseTo(0.98, 2);

    expect(computeApexSessionRatchetFloor(0.25, 0)).toBeNull();
    expect(computeApexSessionRatchetFloor(0.45, 0)).toBeCloseTo(0.34, 2);
    expect(computeApexSessionRatchetFloor(1.0, 0)).toBeCloseTo(0.68, 2);
  });

  it("enforces Final-Tick (<=1t) and Final-Second (<=2s) guards while keeping ACCU exempt", () => {
    const tickGuard = evaluateApexLegExit({
      role: "shield_notouch",
      contractType: "NOTOUCH",
      duration: 5,
      durationUnit: "t",
      buyPrice: 0.35,
      payout: 0.55,
      bidPrice: 0.52,
      peakBidPrice: 0.53,
      isValidToSell: true,
      isSold: false,
      sellInFlight: false,
      remainingTicks: 1,
      remainingSeconds: 1,
      entrySpot: 1000,
      currentSpot: 1000,
      barrierOffset: 1.2,
      polarity: 1,
    });
    expect(tickGuard.shouldSell).toBe(false);
    expect(tickGuard.trigger).toBe("final_guard");

    const secGuard = evaluateApexLegExit({
      role: "wing_onetouch",
      contractType: "ONETOUCH",
      duration: 15,
      durationUnit: "s",
      buyPrice: 0.35,
      payout: 1.55,
      bidPrice: 0.65,
      peakBidPrice: 0.75,
      isValidToSell: true,
      isSold: false,
      sellInFlight: false,
      remainingTicks: 2,
      remainingSeconds: 2,
      entrySpot: 1000,
      currentSpot: 1000.8,
      barrierOffset: 1.1,
      polarity: 1,
    });
    expect(secGuard.shouldSell).toBe(false);
    expect(secGuard.trigger).toBe("final_guard");

    // ACCU ignores fixed countdown and ratchets cleanly on pullback
    const accuRatchet = evaluateApexLegExit({
      role: "accu_cannon",
      contractType: "ACCU",
      duration: 12,
      durationUnit: "t",
      buyPrice: 1.0,
      payout: 2.0,
      bidPrice: 1.3,
      peakBidPrice: 1.4,
      isValidToSell: true,
      isSold: false,
      sellInFlight: false,
      remainingTicks: 0,
      remainingSeconds: 0,
      entrySpot: 1000,
      currentSpot: 1000.1,
      barrierOffset: 0.8,
      polarity: 1,
    });
    expect(accuRatchet.shouldSell).toBe(true);
    expect(accuRatchet.trigger).toBe("ratchet_lock");
  });

  it("banks +$0.30 on a +$0.40 -> +$0.30 pullback while keeping rising +$1.20+ ONETOUCH runners uncapped", () => {
    // Rising ONETOUCH at +$0.85 profit (at peak, zero pullback): MUST NOT sell prematurely!
    const risingRunner = evaluateApexLegExit({
      role: "wing_onetouch",
      contractType: "ONETOUCH",
      duration: 30,
      durationUnit: "s",
      buyPrice: 0.35,
      payout: 1.65,
      bidPrice: 1.2,
      peakBidPrice: 1.2,
      isValidToSell: true,
      isSold: false,
      sellInFlight: false,
      remainingTicks: 14,
      remainingSeconds: 14,
      entrySpot: 1000,
      currentSpot: 1000.9,
      barrierOffset: 1.1,
      polarity: 1,
    });
    expect(risingRunner.shouldSell).toBe(false);

    // Pullback from +$0.40 peak (bid $0.75) to +$0.30 floor (bid $0.65 — tests IEEE-754 0.65 - 0.35 precision!)
    const pullbackLock = evaluateApexLegExit({
      role: "wing_onetouch",
      contractType: "ONETOUCH",
      duration: 30,
      durationUnit: "s",
      buyPrice: 0.35,
      payout: 1.65,
      bidPrice: 0.65,
      peakBidPrice: 0.75,
      isValidToSell: true,
      isSold: false,
      sellInFlight: false,
      remainingTicks: 10,
      remainingSeconds: 10,
      entrySpot: 1000,
      currentSpot: 1000.5,
      barrierOffset: 1.1,
      polarity: 1,
    });
    expect(pullbackLock.shouldSell).toBe(true);
    expect(pullbackLock.trigger).toBe("ratchet_lock");
  });

  it("triggers Phase-2 Subordinate Salvage on Ω-1 Wing after Outer Shield wins and spot drifts away", () => {
    const phase2 = evaluateApexLegExit({
      role: "wing_onetouch",
      contractType: "ONETOUCH",
      duration: 30,
      durationUnit: "s",
      buyPrice: 0.35,
      payout: 0.78,
      bidPrice: 0.14,
      peakBidPrice: 0.35,
      isValidToSell: true,
      isSold: false,
      sellInFlight: false,
      remainingTicks: 11,
      remainingSeconds: 11,
      entrySpot: 1000,
      currentSpot: 999.65, // Target is +1.00 (1001.00), distance is 1.35 >= 1.15 * 1.00!
      barrierOffset: 1.0,
      polarity: 1,
      companionShieldWon: true,
    });
    expect(phase2.shouldSell).toBe(true);
    expect(phase2.trigger).toBe("phase2_subordinate_salvage");
  });

  it("executes 1:1 Base-Stake Profit Lock (+$0.35) immediately on single-leg, multi-leg, and bounded ceilings", () => {
    // 1. Single resellable ONETOUCH leg hitting +$0.35 (bid $0.70 on $0.35 buy) while still rising -> closes immediately!
    const singleOneToOne = evaluateApexLegExit({
      role: "wing_onetouch",
      contractType: "ONETOUCH",
      duration: 2,
      durationUnit: "m",
      buyPrice: 0.35,
      payout: 1.05,
      bidPrice: 0.7,
      peakBidPrice: 0.7,
      isValidToSell: true,
      isSold: false,
      sellInFlight: false,
      remainingTicks: 90,
      remainingSeconds: 90,
      entrySpot: 1000,
      currentSpot: 1001.2,
      barrierOffset: 1.8,
      polarity: 1,
      oneToOneTargetUsd: 0.35,
    });
    expect(singleOneToOne.shouldSell).toBe(true);
    expect(singleOneToOne.trigger).toBe("one_to_one_lock");

    // 2. Multi-leg Ω-2 round where Digit Subsidy settled +$0.14 and ONETOUCH MTM is +$0.21 -> liveRoundNet = +$0.35!
    const multiRoundOneToOne = evaluateApexLegExit({
      role: "wing_onetouch",
      contractType: "ONETOUCH",
      duration: 2,
      durationUnit: "m",
      buyPrice: 0.35,
      payout: 0.96,
      bidPrice: 0.56,
      peakBidPrice: 0.56,
      isValidToSell: true,
      isSold: false,
      sellInFlight: false,
      remainingTicks: 105,
      remainingSeconds: 105,
      entrySpot: 1000,
      currentSpot: 1000.8,
      barrierOffset: 1.9,
      polarity: 1,
      oneToOneTargetUsd: 0.35,
      liveRoundNet: 0.35,
    });
    expect(multiRoundOneToOne.shouldSell).toBe(true);
    expect(multiRoundOneToOne.trigger).toBe("one_to_one_lock");

    // 3. Bounded single-leg JD* contract ($0.35 -> $0.68 = +$0.33 max < +$0.35): locks at >= 80% (+$0.27) before reversal
    const boundedLock = evaluateApexLegExit({
      role: "jump_intraday",
      contractType: "PUT",
      duration: 15,
      durationUnit: "s",
      buyPrice: 0.35,
      payout: 0.68,
      bidPrice: 0.63,
      peakBidPrice: 0.63,
      isValidToSell: true,
      isSold: false,
      sellInFlight: false,
      remainingTicks: 7,
      remainingSeconds: 7,
      entrySpot: 89_000,
      currentSpot: 88_985,
      barrierOffset: 0,
      polarity: -1,
      oneToOneTargetUsd: 0.35,
    });
    expect(boundedLock.shouldSell).toBe(true);
    expect(boundedLock.trigger).toBe("one_to_one_lock");
  });

  it("qualifies live Deriv 2m-365d intraday Touch/No-Touch capabilities cleanly for AUTO-EXEC without stalling", () => {
    const liveDerivOffers: ContractOffer[] = [
      {
        contractType: "NOTOUCH",
        contractCategory: "touch",
        expiryType: "tick",
        minContractDuration: "5t",
        maxContractDuration: "10t",
        barrier: "+0.62",
        minContractStake: 0.35,
        defaultStake: 0.35,
        pipSize: 0.01,
        underlyingSymbol: "1HZ100V",
      },
      {
        contractType: "ONETOUCH",
        contractCategory: "touch",
        expiryType: "tick",
        minContractDuration: "5t",
        maxContractDuration: "10t",
        barrier: "+0.62",
        minContractStake: 0.35,
        defaultStake: 0.35,
        pipSize: 0.01,
        underlyingSymbol: "1HZ100V",
      },
      {
        contractType: "NOTOUCH",
        contractCategory: "touch",
        expiryType: "intraday",
        minContractDuration: "2m",
        maxContractDuration: "365d",
        barrier: "+2.70",
        minContractStake: 0.35,
        defaultStake: 0.35,
        pipSize: 0.01,
        underlyingSymbol: "1HZ100V",
      },
      {
        contractType: "ONETOUCH",
        contractCategory: "touch",
        expiryType: "intraday",
        minContractDuration: "2m",
        maxContractDuration: "365d",
        barrier: "+2.30",
        minContractStake: 0.35,
        defaultStake: 0.35,
        pipSize: 0.01,
        underlyingSymbol: "1HZ100V",
      },
    ];

    const liveCaps = extractApexCapabilities("1HZ100V", liveDerivOffers);
    expect(liveCaps.notouchMin?.minMin).toBe(2);
    expect(liveCaps.onetouchMin?.minMin).toBe(2);

    const calmSteps: number[] = Array.from({ length: 45 }, (_, i) => (i % 2 === 0 ? 0.26 : -0.24));
    const phase = computeApexPhaseState(makeTicksFromSteps(1400, calmSteps, 1), "1HZ100V", 0.01);
    const bp = buildApexBlueprint({
      phase,
      caps: liveCaps,
      sessionNetPnl: 0,
      topologyFilter: "auto",
      oneToOneLockEnabled: true,
    });
    expect(bp).not.toBeNull();
    expect(bp!.topology).toBe("subordinate_scissors");
    expect(bp!.legs[0].durationUnit).toBe("m");
    expect(bp!.legs[1].durationUnit).toBe("m");
    expect(bp!.legs[0].resellable).toBe(true);
    expect(bp!.legs[1].resellable).toBe(true);

    // Typical live Deriv quotes for 2m NOTOUCH ($0.35 -> $0.49) + 3m ONETOUCH ($0.35 -> $0.74)
    const val = evaluateApexBlueprintQuotes({
      blueprint: bp!,
      quotes: [
        { id: "q-nt-2m", ask: 0.35, payout: 0.49 },
        { id: "q-ot-3m", ask: 0.35, payout: 0.74 },
      ],
    });
    expect(val).not.toBeNull();
    expect(val!.zeroDoubleLossGuaranteed).toBe(true);
    expect(val!.qualifies).toBe(true);
  });
});

describe("Page 11 — Session Analytics, Audit CSV, SSR UI & Page 10 Stealth Isolation", () => {
  it("computes session ledger statistics, house-vault unlock state, and RFC-4180 CSV", () => {
    const summary = computeApexSessionSummary([0.52, -0.18, 0.64]);
    expect(summary.netPnl).toBeCloseTo(0.98, 2);
    expect(summary.roundsWon).toBe(2);
    expect(summary.roundsLost).toBe(1);
    expect(summary.maxDrawdown).toBeCloseTo(0.18, 2);
    expect(summary.houseVaultUnlocked).toBe(true);

    const csv = buildApexAuditCsv([
      {
        id: 1,
        timestampIso: "2026-11-30T06:45:00.000Z",
        event: "ROUND_SETTLED",
        symbol: "1HZ100V",
        topologyCode: "Ω-1",
        summary: 'Golden 2x, "both legs" settled',
        totalStake: 0.7,
        totalReturn: 1.34,
        netPnl: 0.64,
        evPct: 8.45,
      },
    ]);
    expect(csv).toContain("timestamp_iso,event,symbol,topology");
    expect(csv).toContain('"Golden 2x, ""both legs"" settled"');
  });

  it("renders ApexSymphonyPage SSR cleanly with zero retail clichés and zero stealth leaks", () => {
    const html = renderToStaticMarkup(
      createElement(ApexSymphonyPage, {
        sessionRef: { current: null },
        connected: false,
        accounts: [],
        accountId: "",
        accountKind: "unknown",
        balance: null,
        currency: "USD",
        onConnect: () => {},
        onAccountChange: () => {},
        onNotice: () => {},
        bindContractListener: () => {},
        bindNavigationGuard: () => {},
      }),
    );

    expect(html).toContain("THE APEX SYMPHONY ENGINE");
    expect(html).toContain("AUTO-EXEC: PAUSED");
    expect(html).toContain("1:1 +$0.35 LOCK: OFF");
    expect(html).toContain("FLATTEN ALL");
    expect(html).toContain("Export CSV");
    for (const sym of APEX_SYMBOLS) {
      expect(html).toContain(sym);
    }
    // Strict ban on retail indicators & strict Page 10 stealth preservation
    expect(html).not.toMatch(/\b(RSI|MACD|Bollinger)\b/i);
    expect(html).not.toMatch(/op-mt5-7x9k/i);
    expect(html).not.toMatch(/\bMT5\b/i);
  });

  it("registers #/apex-symphony publicly in App <nav> while keeping Page 10 (#/op-mt5-7x9k) 100% hidden", () => {
    const appHtml = renderToStaticMarkup(createElement(App));
    expect(appHtml).toContain('href="#/apex-symphony"');
    expect(appHtml).toContain("Apex Engine");
    expect(appHtml).not.toContain("op-mt5-7x9k");
    expect(appHtml).not.toMatch(/\bMT5\b/i);
  });
});
