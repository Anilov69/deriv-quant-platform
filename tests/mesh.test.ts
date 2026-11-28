import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import MeshHedgePage from "@/pages/MeshHedgePage";
import {
  MESH_1HZ_SYMBOLS,
  MESH_MODE_CATALOG,
  buildMesh,
  buildMeshArchitecturePlan,
  buildMeshAuditCsv,
  buildMeshStep2Legs,
  bundleTotal,
  computeDigitDroughtProfile,
  computeMeshRoundSettlement,
  computeRiskPlan,
  decimalsFromPip,
  digitsFromQuotes,
  evaluateMesh,
  extractMeshSymbolSpec,
  formatQuote,
  lastDigit,
  sizeMeshBaseStake,
  splitStakes,
} from "@/utils/transitionMeshMath";

describe("Page 03 MeshHedgePage SSR render & mobile-first command center", () => {
  it("renders cleanly without TDZ, hook, or closure errors in both disconnected and connected states", () => {
    const baseProps = {
      sessionRef: { current: null },
      symbols: MESH_1HZ_SYMBOLS.map((symbol) => ({
        symbol,
        name: symbol,
        pip: 0.01,
        family: "continuous" as const,
      })),
      accounts: [{ id: "VRTC1001", currency: "USD", kind: "demo" as const, label: "Demo" }],
      accountId: "VRTC1001",
      accountKind: "demo" as const,
      balance: 13.0,
      currency: "USD",
      onConnect: () => undefined,
      onAccountChange: () => undefined,
      onNotice: () => undefined,
      bindContractListener: () => undefined,
    };

    const disconnectedHtml = renderToStaticMarkup(
      createElement(MeshHedgePage, { ...baseProps, connected: false }),
    );
    expect(disconnectedHtml).toContain("HIGH-PROBABILITY DIGITMATCH MESH ENGINE");
    expect(disconnectedHtml).toContain("Live 10-Digit Coverage &amp; Payoff Matrix");
    expect(disconnectedHtml).toContain("CONNECT DERIV");

    const connectedHtml = renderToStaticMarkup(
      createElement(MeshHedgePage, { ...baseProps, connected: true }),
    );
    expect(connectedHtml).toContain("ARM MESH");
    expect(connectedHtml).toContain("FIRE 1× MESH");
  });
});

describe("digit extraction & 100-tick drought profiler", () => {
  it("formats with symbol precision before extracting trailing zeros and ranks distinct longest-drought digits", () => {
    expect(formatQuote(1234.5, 2)).toBe("1234.50");
    expect(lastDigit(1234.5, 2)).toBe(0);
    expect(decimalsFromPip(0.01)).toBe(2);
    expect(digitsFromQuotes([1.2, 1.25, 1.0, 1.09], 2)).toEqual([0, 5, 0, 9]);

    // Build 40 quotes ending in digits 0..6 repeatedly so 7, 8, 9 have the longest 40-tick droughts
    const quotes = Array.from({ length: 40 }, (_, i) => 100 + (i % 7) * 0.01);
    const profile = computeDigitDroughtProfile(quotes, 2);
    expect(profile.ready).toBe(true);
    expect(profile.top3DroughtDigits).toEqual([7, 8, 9]);
    expect(profile.maxDrought).toBe(40);
    expect(new Set(profile.top3DroughtDigits).size).toBe(3);
  });
});

describe("Five Multi-Node DIGITMATCH Architectures (Inventions + Baselines A, B, C)", () => {
  const sampleQuotes = Array.from({ length: 50 }, (_, i) => 500 + (i % 7) * 0.01); // 7, 8, 9 longest drought
  const profile = computeDigitDroughtProfile(sampleQuotes, 2);

  it("supports all 5 modes with Quantum Insured Cascade as flagship default", () => {
    expect(MESH_MODE_CATALOG.map((m) => m.id)).toEqual([
      "quantum_cascade",
      "twin_insured_net",
      "cushion_match_net",
      "house_money_3x",
      "drought_mesh_3x",
    ]);
  });

  it("verifies Quantum Insured Cascade ($0.35 max principal risk, +$3.53 jackpot, +$0.35 +1R cushion win)", () => {
    const plan = buildMeshArchitecturePlan({
      mode: "quantum_cascade",
      symbol: "1HZ100V",
      baseStake: 0.35,
      profile,
    });
    expect(plan.isTwoStep).toBe(true);
    expect(plan.principalAtRisk).toBe(0.35);
    expect(plan.jackpotProbPct).toBe(4.0);
    expect(plan.cushionSaveProbPct).toBe(24.0);
    expect(plan.combinedProtectedPct).toBe(28.0);
    expect(plan.projectedJackpotNet).toBe(3.53);
    expect(plan.projectedCushionNet).toBe(0.35);
    expect(plan.blendedVigPct).toBeLessThan(4.0);

    // Dynamic Step-2 split from actual settled Step-1 payout ($0.85 -> $0.35 MATCH + $0.50 OVER 2)
    const step2 = buildMeshStep2Legs({
      mode: "quantum_cascade",
      symbol: "1HZ100V",
      step1Payout: 0.85,
      baseStake: 0.35,
      profile,
    });
    expect(step2.legs).toHaveLength(2);
    expect(step2.legs[0]).toMatchObject({ contractType: "DIGITMATCH", barrier: "7", stake: 0.35 });
    expect(step2.legs[1]).toMatchObject({ contractType: "DIGITOVER", barrier: "2", stake: 0.5 });
  });

  it("verifies Twin-Sniper Insured Net (20% 9.09x jackpot, 70% covered) and Baselines A, B, C", () => {
    const twin = buildMeshArchitecturePlan({
      mode: "twin_insured_net",
      symbol: "1HZ75V",
      baseStake: 0.35,
      profile,
    });
    expect(twin.principalAtRisk).toBe(1.4);
    expect(twin.jackpotProbPct).toBe(20);
    expect(twin.combinedProtectedPct).toBe(70);
    expect(twin.projectedJackpotNet).toBe(2.76);
    expect(twin.sniperDigits).toEqual([7, 8]);

    const baseB = buildMeshArchitecturePlan({
      mode: "cushion_match_net",
      symbol: "1HZ50V",
      baseStake: 0.35,
      profile,
    });
    expect(baseB.principalAtRisk).toBe(1.05);
    expect(baseB.combinedProtectedPct).toBe(70);
    expect(baseB.projectedJackpotNet).toBe(3.11);
    expect(baseB.projectedCushionNet).toBe(-0.07);

    const baseC = buildMeshArchitecturePlan({
      mode: "house_money_3x",
      symbol: "1HZ25V",
      baseStake: 0.35,
      profile,
    });
    expect(baseC.principalAtRisk).toBe(0.35);
    expect(baseC.projectedJackpotNet).toBe(2.9);
    const step2C = buildMeshStep2Legs({
      mode: "house_money_3x",
      symbol: "1HZ25V",
      step1Payout: 1.12,
      baseStake: 0.35,
      profile,
    });
    expect(step2C.legs.map((l) => l.stake)).toEqual([0.35, 0.35, 0.35]);
    expect(step2C.skimmedProfit).toBe(0.07);

    const baseA = buildMeshArchitecturePlan({
      mode: "drought_mesh_3x",
      symbol: "1HZ10V",
      baseStake: 0.35,
      profile,
    });
    expect(baseA.principalAtRisk).toBe(1.05);
    expect(baseA.jackpotProbPct).toBe(30);
    expect(baseA.projectedJackpotNet).toBe(2.13);
  });

  it("mirrors DIGITUNDER 7 cushion automatically when primary sniper digit is in {0, 1, 2}", () => {
    const highDigitsOnly = Array.from({ length: 45 }, (_, i) => 200 + (3 + (i % 7)) * 0.01); // 0, 1, 2 longest drought!
    const lowProfile = computeDigitDroughtProfile(highDigitsOnly, 2);
    expect(lowProfile.top3DroughtDigits[0]).toBe(0);
    const planLow = buildMeshArchitecturePlan({
      mode: "cushion_match_net",
      symbol: "1HZ100V",
      baseStake: 0.35,
      profile: lowProfile,
    });
    expect(planLow.step1Legs[0]).toMatchObject({ contractType: "DIGITMATCH", barrier: "0" });
    expect(planLow.step1Legs[1]).toMatchObject({ contractType: "DIGITUNDER", barrier: "7" });
    expect(planLow.projectedJackpotNet).toBe(3.11);
  });
});

describe("Zero-Martingale Principal Shield, Exact Settlement Summation & CSV Export", () => {
  it("locks $0.35 base stake when sessionPnl <= 0 and computes exact multi-stage settled P&L", () => {
    expect(sizeMeshBaseStake({ sessionPnl: 0, requestedBase: 0.55 })).toBe(0.35);
    expect(sizeMeshBaseStake({ sessionPnl: -1.05, requestedBase: 0.65 })).toBe(0.35);
    expect(sizeMeshBaseStake({ sessionPnl: 2.2, requestedBase: 0.35, profitScaling: true })).toBe(0.4);

    // Quantum Cascade full jackpot settlement: Step 1 ($0.35 -> $0.85), Step 2 ($0.35->$3.18 + $0.50->$0.70)
    const jackpotSettle = computeMeshRoundSettlement({
      mode: "quantum_cascade",
      step1Legs: [{ role: "door", contractType: "DIGITOVER", barrier: "5", buyPrice: 0.35, collected: 0.85 }],
      step2Legs: [
        { role: "sniper", contractType: "DIGITMATCH", barrier: "7", buyPrice: 0.35, collected: 3.18 },
        { role: "cushion", contractType: "DIGITOVER", barrier: "2", buyPrice: 0.5, collected: 0.7 },
      ],
    });
    expect(jackpotSettle.netRoundPnl).toBe(3.53);
    expect(jackpotSettle.jackpotHits).toBe(1);
    expect(jackpotSettle.outcome).toBe("JACKPOT_9X");

    // Quantum Cascade cushion save (+1R win!): Step 1 ($0.35 -> $0.85), Step 2 ($0.35->$0 + $0.50->$0.70)
    const cushionWin = computeMeshRoundSettlement({
      mode: "quantum_cascade",
      step1Legs: [{ role: "door", contractType: "DIGITOVER", barrier: "5", buyPrice: 0.35, collected: 0.85 }],
      step2Legs: [
        { role: "sniper", contractType: "DIGITMATCH", barrier: "7", buyPrice: 0.35, collected: 0 },
        { role: "cushion", contractType: "DIGITOVER", barrier: "2", buyPrice: 0.5, collected: 0.7 },
      ],
    });
    expect(cushionWin.netRoundPnl).toBe(0.35);
    expect(cushionWin.cushionSaves).toBe(1);
    expect(cushionWin.outcome).toBe("CUSHION_WIN");

    const spec = extractMeshSymbolSpec("1HZ100V", [
      {
        contractType: "DIGITMATCH",
        contractCategory: "digits",
        minContractDuration: "1t",
        maxContractDuration: "10t",
        expiryType: "tick",
        barrier: "0",
        defaultStake: 0.35,
        minContractStake: 0.35,
        pipSize: 0.01,
        underlyingSymbol: "1HZ100V",
      },
    ]);
    expect(spec.supportsDigitMatch).toBe(true);

    const csv = buildMeshAuditCsv([]);
    expect(csv).toBe(
      "Timestamp,Mesh Mode,Symbol,Active Mesh Legs,Settled Digit,Jackpot Hits,Total Outlay,Net Round P&L",
    );

    // Legacy compatibility sanity check
    expect(bundleTotal(splitStakes(0.35, false))).toBe(1.05);
    expect(buildMesh([1, 2, 3], 3).total).toBe(3);
    expect(computeRiskPlan({ baseStake: 0.35, predictionCount: 3, splitMode: "equal", martingaleEnabled: false, multiplier: 1.6, maxLevels: 2 }).autoStopLoss).toBe(1.05);
    expect(evaluateMesh([1.01, 1.02, 1.03], 2, [3], false).center).toBe(3);
  });
});
