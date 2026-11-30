import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import App from "@/App";
import SqueezeIgnitionPage from "@/pages/SqueezeIgnitionPage";
import type { ContractOffer, Tick } from "@/deriv";
import {
  SQUEEZE_BASE_STAKE,
  SQUEEZE_DEFAULT_MIN_SCORE,
  SQUEEZE_SYMBOLS,
  SQUEEZE_UNIVERSE,
  advanceVaultLadderOnSettlement,
  analyzeSqueezeConfluence,
  buildSqueezeAuditCsv,
  buildSqueezeBlueprint,
  computeEmaSeries,
  computeSqueezeSessionSummary,
  computeVaultLadderAllocation,
  computeWilderRsi,
  defaultSqueezeCapabilities,
  detectFairValueGap,
  detectLiquiditySweep,
  evaluateSqueezeQuotes,
  extractSqueezeCapabilities,
} from "@/utils/squeezeIgnitionMath";
import type { VaultLadderState } from "@/utils/squeezeIgnitionMath";

function makeTicks(quotes: readonly number[], stepSec = 1): Tick[] {
  return quotes.map((q, idx) => ({
    epoch: 1_700_100_000 + idx * stepSec,
    quote: Number(q.toFixed(4)),
  }));
}

const VOL_OFFERS: ContractOffer[] = [
  {
    contractType: "CALL",
    contractCategory: "callput",
    expiryType: "tick",
    minContractDuration: "1t",
    maxContractDuration: "10t",
    barrier: null,
    defaultStake: 0.35,
    minContractStake: 0.35,
    pipSize: 0.01,
    underlyingSymbol: "1HZ100V",
  },
  {
    contractType: "PUT",
    contractCategory: "callput",
    expiryType: "tick",
    minContractDuration: "1t",
    maxContractDuration: "10t",
    barrier: null,
    defaultStake: 0.35,
    minContractStake: 0.35,
    pipSize: 0.01,
    underlyingSymbol: "1HZ100V",
  },
  {
    contractType: "ONETOUCH",
    contractCategory: "touch",
    expiryType: "tick",
    minContractDuration: "5t",
    maxContractDuration: "10t",
    barrier: "+0.65",
    defaultStake: 0.35,
    minContractStake: 0.35,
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
    defaultStake: 0.35,
    minContractStake: 0.35,
    pipSize: 0.01,
    underlyingSymbol: "1HZ100V",
  },
];

const JD75_OFFERS: ContractOffer[] = [
  {
    contractType: "CALL",
    contractCategory: "callput",
    expiryType: "intraday",
    minContractDuration: "15s",
    maxContractDuration: "3600s",
    barrier: "89300.00",
    defaultStake: 0.35,
    minContractStake: 0.35,
    pipSize: 0.01,
    underlyingSymbol: "JD75",
  },
];

describe("Page 05 — Retail TTM Squeeze & Smart-Money Confluence Engine", () => {
  it("defines a 10-market synthetic universe and computes EMA & Wilder RSI accurately", () => {
    expect(SQUEEZE_UNIVERSE).toHaveLength(10);
    expect(SQUEEZE_BASE_STAKE).toBe(0.35);

    const rising = Array.from({ length: 25 }, (_, i) => 100 + i * 0.5);
    const falling = Array.from({ length: 25 }, (_, i) => 100 - i * 0.5);
    expect(computeWilderRsi(rising, 14)).toBeGreaterThan(85);
    expect(computeWilderRsi(falling, 14)).toBeLessThan(15);

    const ema = computeEmaSeries([10, 10, 10, 14, 18], 3);
    expect(ema).toHaveLength(5);
    expect(ema[4]).toBeGreaterThan(14);
  });

  it("detects TTM Volatility Squeeze coil and breakout ignition fire", () => {
    // Tight alternating range (large step-to-step ATR relative to tiny SD -> BB inside Keltner!)
    const coiled: number[] = [];
    for (let i = 0; i < 36; i += 1) {
      coiled.push(1000 + (i % 2 === 0 ? 0.35 : -0.35));
    }
    const coilTel = analyzeSqueezeConfluence(makeTicks(coiled), "1HZ100V", 0.01);
    expect(coilTel.ready).toBe(true);
    expect(coilTel.squeezeOn).toBe(true);
    expect(coilTel.squeezeRatio).toBeLessThanOrEqual(1.04);

    // Explosive bullish breakout from the coil!
    const breakout = [...coiled, 1000.65, 1001.25, 1001.95];
    const fireTel = analyzeSqueezeConfluence(makeTicks(breakout), "1HZ100V", 0.01);
    expect(fireTel.squeezeFired).toBe(true);
    expect(fireTel.signalKind).toBe("SQUEEZE_IGNITION");
    expect(fireTel.direction).toBe("BULL");
    expect(fireTel.confluenceScore).toBeGreaterThanOrEqual(SQUEEZE_DEFAULT_MIN_SCORE);
  });

  it("fires genuine auto-exec signals on realistic Brownian tick paths even before contracts_for resolves", () => {
    const fallbackCaps = defaultSqueezeCapabilities("1HZ100V");
    expect(fallbackCaps.callPutTickAvailable).toBe(true);
    expect(fallbackCaps.onetouchTickMax).toBeGreaterThanOrEqual(8);

    // Deterministic pseudo-random walk across 80 ticks: must both coil and fire >= SQUEEZE_DEFAULT_MIN_SCORE
    let seed = 42;
    const nextNorm = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const u1 = Math.max(1e-6, seed / 0xffffffff);
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const u2 = seed / 0xffffffff;
      return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    };
    const walk: number[] = [1500];
    let qualifiedTicks = 0;
    let coiledTicks = 0;
    for (let i = 1; i <= 90; i += 1) {
      walk.push(walk[walk.length - 1] + nextNorm() * 0.28);
      if (walk.length >= 30) {
        const tel = analyzeSqueezeConfluence(makeTicks(walk), "1HZ100V", 0.01);
        if (tel.squeezeOn) coiledTicks += 1;
        const bp = buildSqueezeBlueprint({
          telemetry: tel,
          caps: fallbackCaps,
          weapon: "gear_shift_ladder",
          ladder: { currentStep: 1, maxSteps: 3, streakProfitSoFar: 0, lockedVaultThisStreak: 0, totalVaultedProfit: 0 },
          baseStake: 0.35,
        });
        if (bp && bp.signalKind !== "SCANNING" && bp.confluenceScore >= SQUEEZE_DEFAULT_MIN_SCORE) {
          qualifiedTicks += 1;
        }
      }
    }
    expect(coiledTicks).toBeGreaterThan(0);
    expect(qualifiedTicks).toBeGreaterThan(0);
  });

  it("detects ICT Liquidity Sweeps (SSL & BSL stop-hunts) and Fair Value Gaps (FVG)", () => {
    // Range [999.50 .. 1000.50], then stop-hunt wick down to 998.90 followed by sharp snap-back to 999.85
    const baseRange = Array.from({ length: 26 }, (_, i) => 1000 + (i % 2 === 0 ? 0.45 : -0.45));
    const sslSweepQuotes = [...baseRange, 999.6, 998.85, 999.45, 999.88];
    const sweep = detectLiquiditySweep(sslSweepQuotes, 0.7);
    expect(sweep).not.toBeNull();
    expect(sweep!.direction).toBe("BULL");
    expect(sweep!.rejectionStrengthAtr).toBeGreaterThan(0.45);

    // Monotonic 3-tick bullish impulse creating a Fair Value Gap
    const fvgQuotes = [...baseRange, 1000.1, 1000.95, 1001.65];
    const fvg = detectFairValueGap(fvgQuotes, 0.65);
    expect(fvg).not.toBeNull();
    expect(fvg!.direction).toBe("BULL");
    expect(fvg!.top).toBeGreaterThan(fvg!.bottom);
  });
});

describe("Page 05 — Vault-Split House-Money Compounding Ladder (Zero Martingale)", () => {
  it("resets strictly to $0.35 on any loss (Zero Martingale) and runs Step 2 as a 94%+ house-money freeroll", () => {
    const step1State: VaultLadderState = {
      currentStep: 1,
      maxSteps: 3,
      streakProfitSoFar: 0,
      lockedVaultThisStreak: 0,
      totalVaultedProfit: 0,
    };

    const alloc1 = computeVaultLadderAllocation({ ladder: step1State, baseStake: 0.35 });
    expect(alloc1.step).toBe(1);
    expect(alloc1.stake).toBe(0.35);

    // Loss on Step 1 -> stays at Step 1 ($0.35), zero Martingale!
    const afterLoss = advanceVaultLadderOnSettlement({
      prev: step1State,
      roundNetProfit: -0.35,
      newlyVaultedBeforeRound: 0,
    });
    expect(afterLoss.next.currentStep).toBe(1);
    expect(afterLoss.next.streakProfitSoFar).toBe(0);
    expect(computeVaultLadderAllocation({ ladder: afterLoss.next, baseStake: 0.35 }).stake).toBe(0.35);

    // Win +$0.33 on Step 1 -> advances to Step 2 with 94.3% house-money coverage (-$0.02 floor!)
    const afterWin1 = advanceVaultLadderOnSettlement({
      prev: step1State,
      roundNetProfit: 0.33,
      newlyVaultedBeforeRound: 0,
    });
    expect(afterWin1.next.currentStep).toBe(2);
    expect(afterWin1.next.streakProfitSoFar).toBe(0.33);

    const alloc2 = computeVaultLadderAllocation({ ladder: afterWin1.next, baseStake: 0.35 });
    expect(alloc2.step).toBe(2);
    expect(alloc2.stake).toBe(0.35);
    expect(alloc2.houseMoneyPct).toBeGreaterThan(94);
    expect(alloc2.guaranteedFloorIfLostUsd).toBeCloseTo(-0.02, 2);

    // Win +$0.67 on Step 2 (8t ONETOUCH Rocket!) -> total streak = +$1.00!
    // Step 3 locks 50% (+$0.50) permanently into Vault BEFORE firing $0.50 surge!
    const afterWin2 = advanceVaultLadderOnSettlement({
      prev: afterWin1.next,
      roundNetProfit: 0.67,
      newlyVaultedBeforeRound: alloc2.newlyVaultedUsd,
    });
    expect(afterWin2.next.currentStep).toBe(3);
    expect(afterWin2.next.streakProfitSoFar).toBeCloseTo(1.0, 2);

    const alloc3 = computeVaultLadderAllocation({
      ladder: afterWin2.next,
      baseStake: 0.35,
      vaultLockPct: 50,
    });
    expect(alloc3.step).toBe(3);
    expect(alloc3.newlyVaultedUsd).toBeCloseTo(0.5, 2);
    expect(alloc3.stake).toBeCloseTo(0.5, 2);
    // Even if Step 3 loses (-$0.50), cycle STILL finishes +$0.50 GREEN!
    expect(alloc3.guaranteedFloorIfLostUsd).toBeCloseTo(0.5, 2);

    const afterStep3Miss = advanceVaultLadderOnSettlement({
      prev: afterWin2.next,
      roundNetProfit: -0.5,
      newlyVaultedBeforeRound: alloc3.newlyVaultedUsd,
    });
    expect(afterStep3Miss.next.currentStep).toBe(1);
    expect(afterStep3Miss.next.totalVaultedProfit).toBeCloseTo(0.5, 2);
    expect(afterStep3Miss.completedStreakPnl).toBeCloseTo(0.5, 2);

    // And if Step 3 hits (+$0.85), total Vault jumps to +$1.85 from a $0.35 seed!
    const afterStep3Win = advanceVaultLadderOnSettlement({
      prev: afterWin2.next,
      roundNetProfit: 0.85,
      newlyVaultedBeforeRound: alloc3.newlyVaultedUsd,
    });
    expect(afterStep3Win.next.currentStep).toBe(1);
    expect(afterStep3Win.next.totalVaultedProfit).toBeCloseTo(1.85, 2);
  });
});

describe("Page 05 — All 4 Fast Execution Weapons, SSR UI & Time Collar Replacement", () => {
  const volCaps = extractSqueezeCapabilities("1HZ100V", VOL_OFFERS);
  const jdCaps = extractSqueezeCapabilities("JD75", JD75_OFFERS);

  it("routes fast 5t/8t/1t/15s blueprints across W-1..W-4 (zero 2m/3m slow contracts) and qualifies cleanly", () => {
    const coiled = Array.from({ length: 34 }, (_, i) => 1000 + (i % 2 === 0 ? 0.35 : -0.35));
    const tel = analyzeSqueezeConfluence(makeTicks([...coiled, 1000.65, 1001.3, 1002.0]), "1HZ100V", 0.01);

    // W-1 Step 1 = 5t CALL Door; W-1 Step 2 = 8t ONETOUCH Rocket!
    const bpStep1 = buildSqueezeBlueprint({
      telemetry: tel,
      caps: volCaps,
      weapon: "gear_shift_ladder",
      ladder: { currentStep: 1, maxSteps: 3, streakProfitSoFar: 0, lockedVaultThisStreak: 0, totalVaultedProfit: 0 },
      baseStake: 0.35,
    });
    expect(bpStep1!.legs[0].contractType).toBe("CALL");
    expect(bpStep1!.legs[0].duration).toBe(5);
    expect(bpStep1!.legs[0].durationUnit).toBe("t");

    const bpStep2 = buildSqueezeBlueprint({
      telemetry: tel,
      caps: volCaps,
      weapon: "gear_shift_ladder",
      ladder: { currentStep: 2, maxSteps: 3, streakProfitSoFar: 0.33, lockedVaultThisStreak: 0, totalVaultedProfit: 0 },
      baseStake: 0.35,
    });
    expect(bpStep2!.legs[0].contractType).toBe("ONETOUCH");
    expect(bpStep2!.legs[0].duration).toBe(8);
    expect(bpStep2!.legs[0].durationUnit).toBe("t");

    const val = evaluateSqueezeQuotes({
      blueprint: bpStep2!,
      quotes: [{ id: "q-ot", ask: 0.35, payout: 0.98 }],
      minScore: 60,
    });
    expect(val).not.toBeNull();
    expect(val!.maxNetProfit).toBeCloseTo(0.63, 2);
    expect(val!.qualifies).toBe(true);

    // W-3 Shielded SMC = 5t CALL + 1t DIGITOVER 2
    const bpShield = buildSqueezeBlueprint({
      telemetry: tel,
      caps: volCaps,
      weapon: "shielded_smc",
      ladder: { currentStep: 1, maxSteps: 3, streakProfitSoFar: 0, lockedVaultThisStreak: 0, totalVaultedProfit: 0 },
      baseStake: 0.35,
    });
    expect(bpShield!.legs).toHaveLength(2);
    expect(bpShield!.legs[1].contractType).toBe("DIGITOVER");
    expect(bpShield!.legs[1].duration).toBe(1);

    // JD75 routes 15s intraday CALL/PUT cleanly
    const jdTel = analyzeSqueezeConfluence(makeTicks([...coiled, 1000.65, 1001.3, 1002.0]), "JD75", 0.01);
    const bpJd = buildSqueezeBlueprint({
      telemetry: jdTel,
      caps: jdCaps,
      weapon: "classic_paroli_call",
      ladder: { currentStep: 1, maxSteps: 3, streakProfitSoFar: 0, lockedVaultThisStreak: 0, totalVaultedProfit: 0 },
      baseStake: 0.35,
    });
    expect(bpJd!.legs[0].duration).toBe(15);
    expect(bpJd!.legs[0].durationUnit).toBe("s");
  });

  it("computes session analytics, RFC-4180 CSV, and replaces Time Collar in App <nav> while keeping Page 10 hidden", () => {
    const sum = computeSqueezeSessionSummary([0.33, 0.67, -0.35]);
    expect(sum.netPnl).toBeCloseTo(0.65, 2);
    expect(sum.wins).toBe(2);
    expect(sum.losses).toBe(1);

    const csv = buildSqueezeAuditCsv([
      {
        id: 1,
        timestampIso: "2026-11-30T11:30:00.000Z",
        event: "SETTLED",
        symbol: "1HZ100V",
        weaponCode: "W-1 · S2",
        signalKind: "SQUEEZE_IGNITION",
        score: 78,
        stake: 0.35,
        netPnl: 0.67,
        summary: 'Rocket hit, "Vault" updated',
      },
    ]);
    expect(csv).toContain('"Rocket hit, ""Vault"" updated"');

    const pageHtml = renderToStaticMarkup(
      createElement(SqueezeIgnitionPage, {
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
      }),
    );
    expect(pageHtml).toContain("THE SMC × SQUEEZE VAULT ENGINE");
    expect(pageHtml).toContain("AUTO-EXEC: PAUSED");
    expect(pageHtml).toContain("1:1 +$0.35 LOCK: OFF");
    expect(pageHtml).toContain("FLATTEN ALL");
    for (const sym of SQUEEZE_SYMBOLS) {
      expect(pageHtml).toContain(sym);
    }

    const appHtml = renderToStaticMarkup(createElement(App));
    expect(appHtml).toContain('href="#/squeeze-ignition"');
    expect(appHtml).toContain("Squeeze Vault");
    expect(appHtml).not.toContain("Time Collar");
    expect(appHtml).not.toContain("op-mt5-7x9k");
    expect(appHtml).not.toMatch(/\bMT5\b/i);
  });
});
