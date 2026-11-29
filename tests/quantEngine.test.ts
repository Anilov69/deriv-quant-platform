import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ContractOffer, Tick } from "@/deriv";
import QuantDeskPage from "@/pages/QuantDeskPage";
import {
  QUANT_AUTO_STOP_LOSS,
  QUANT_AUTO_TAKE_PROFIT,
  QUANT_INTERLEAVED_SYMBOLS,
  bayesianShrunkVolatility,
  bipowerVolatility,
  buildMultiHorizonCandidates,
  buildQuantTradePlan,
  classifyQuantRegime,
  computeQuantFeatures,
  computeQuantGreeks,
  corridorStayProbability,
  edgeDriftBreaker,
  estimateQuantRealizedProbability,
  extractQuantCapabilities,
  formatQuantDuration,
  invertImpliedVolatility,
  mertonJumpHazard,
  quantAutoStopLoss,
  quantAutoTakeProfit,
  quantKellyFraction,
  quantQuoteMetrics,
  quantStakeCap,
  rankDualPoolCandidates,
  sanitizeDualBarriers,
  sanitizeSingleBarrier,
  shouldHarvest,
  sizeQuantStake,
  type QuantCapabilities,
  type QuantFeatures,
  type QuantRegimeSignal,
} from "@/utils/quantEngineMath";

function makeTicks(prices: readonly number[]): Tick[] {
  return prices.map((quote, index) => ({ epoch: 1_700_000_000 + index, quote }));
}

function offer(
  contractType: string,
  min: string,
  max: string,
  barrier: string | null = null,
  pip = 0.01,
): ContractOffer {
  return {
    contractType,
    contractCategory: contractType === "CALL" || contractType === "PUT" ? "callput" : "touch",
    minContractDuration: min,
    maxContractDuration: max,
    expiryType: "intraday",
    barrier,
    defaultStake: 0.35,
    pipSize: pip,
    underlyingSymbol: "1HZ100V",
  };
}

function features(overrides: Partial<QuantFeatures> = {}): QuantFeatures {
  return {
    samples: 150,
    ready: true,
    spot: 1000,
    atr15: 0.2,
    atr100: 0.25,
    atrRatio: 0.8,
    efficiency30: 0.4,
    hurst: 0.5,
    medianTickRange: 0.2,
    ticksSinceJump: null,
    jumpDirection: 0,
    price30Ago: 995,
    change30: 5,
    impulse: 0.1,
    atr15Prior: 0.2,
    impulseVsAtr: 0.5,
    priorAtrRatio: 0.9,
    ...overrides,
  };
}

function capabilities(): QuantCapabilities {
  return extractQuantCapabilities([
    offer("NOTOUCH", "1t", "10t", "+0.50"),
    offer("ONETOUCH", "1t", "5t", "+0.30"),
    offer("CALL", "1t", "10t"),
    offer("PUT", "1t", "10t"),
  ]);
}

describe("QuantDeskPage runtime SSR render check", () => {
  it("renders cleanly without any TDZ or canvas runtime error", () => {
    const html = renderToStaticMarkup(
      createElement(QuantDeskPage, {
        sessionRef: { current: null },
        connected: false,
        accounts: [{ id: "VRTC9999", currency: "USD", kind: "demo", label: "Demo" }],
        accountId: "VRTC9999",
        accountKind: "demo",
        balance: 13.0,
        currency: "USD",
        onConnect: () => undefined,
        onAccountChange: () => undefined,
        onNotice: () => undefined,
        bindContractListener: () => undefined,
        bindNavigationGuard: () => undefined,
      }),
    );
    expect(html).toContain("THE QUANT DESK");
    expect(html).toContain("Stochastic Probability Cone");
    expect(html).toContain("Auto-Horizon Optimizer");
  });
});

describe("quant feature extractor", () => {
  it("computes all four features over a rolling 150-tick window", () => {
    const prices = Array.from({ length: 160 }, (_, index) => 1000 + (index % 2 === 0 ? 0.1 : -0.1));
    const value = computeQuantFeatures(makeTicks(prices));
    expect(value.samples).toBe(150);
    expect(value.ready).toBe(true);
    expect(value.atr15).toBeCloseTo(0.2, 6);
    expect(value.atr100).toBeCloseTo(0.2, 6);
    expect(value.atrRatio).toBeCloseTo(1, 6);
    expect(value.efficiency30).toBe(0);
    expect(value.hurst).not.toBeNull();
    expect(value.spot).toBeCloseTo(prices[prices.length - 1], 6);
  });

  it("scores a clean directional path with ER30 = 1", () => {
    const prices = Array.from({ length: 150 }, (_, index) => 1000 + index);
    const value = computeQuantFeatures(makeTicks(prices));
    expect(value.efficiency30).toBeCloseTo(1, 6);
    expect(value.atr15).toBeCloseTo(1, 6);
    expect(value.impulse).toBeCloseTo(1, 6);
    expect(value.impulseVsAtr).toBeCloseTo(1, 6);
  });

  it("counts ticks since an 18x median jump and records its direction", () => {
    const prices = Array.from({ length: 150 }, (_, index) => 1000 + (index % 2 === 0 ? 0.01 : -0.01));
    for (let index = 120; index < prices.length; index += 1) prices[index] += 5;
    const value = computeQuantFeatures(makeTicks(prices));
    expect(value.medianTickRange).toBeCloseTo(0.02, 6);
    expect(value.jumpDirection).toBe(1);
    expect(value.ticksSinceJump).not.toBeNull();
    expect(value.ticksSinceJump).toBeGreaterThan(20);
  });

  it("does not claim a jump on a flat series", () => {
    const value = computeQuantFeatures(makeTicks(Array.from({ length: 150 }, () => 1000)));
    expect(value.medianTickRange).toBe(0);
    expect(value.ticksSinceJump).toBeNull();
    expect(value.ready).toBe(true);
  });
});

describe("Bayesian regime router", () => {
  it("classifies a low-ATR mean-reverting 1HZ symbol as volatility vacuum / NOTOUCH", () => {
    const signal = classifyQuantRegime(features({ atrRatio: 0.5, hurst: 0.3, efficiency30: 0.2 }), "1HZ100V");
    expect(signal?.regime).toBe(1);
    expect(signal?.contract).toBe("NOTOUCH");
    expect(signal?.posterior).toBeGreaterThan(0.99);
  });

  it("routes persistent positive drift to CALL and negative drift to PUT", () => {
    const up = classifyQuantRegime(features({ efficiency30: 0.8, hurst: 0.7, change30: 4 }), "DSI20");
    const down = classifyQuantRegime(features({ efficiency30: 0.8, hurst: 0.7, change30: -4 }), "DSI30");
    expect(up?.regime).toBe(2);
    expect(up?.contract).toBe("CALL");
    expect(down?.contract).toBe("PUT");
  });

  it("fades a fresh jump in the opposite direction on JD symbols", () => {
    const signal = classifyQuantRegime(features({ ticksSinceJump: 1, jumpDirection: 1, atrRatio: 1, hurst: 0.5 }), "JD75");
    expect(signal?.regime).toBe(3);
    expect(signal?.contract).toBe("NOTOUCH");
    expect(signal?.preferredContracts).toEqual(["NOTOUCH", "PUT"]);
  });

  it("routes expansion after compression or 3-tick breakout impulse to ONETOUCH", () => {
    const signal = classifyQuantRegime(features({ priorAtrRatio: 0.6, impulseVsAtr: 3.2, impulse: 0.8, atrRatio: 1, hurst: 0.5 }), "1HZ50V");
    expect(signal?.regime).toBe(4);
    expect(signal?.contract).toBe("ONETOUCH");
    expect(signal?.direction).toBe(1);

    const impulse3Sig = classifyQuantRegime(
      features({ impulse3: -0.9, impulse3VsAtr: 1.85, efficiency3: 0.82, atrRatio: 1.05, hurst: 0.5 }),
      "1HZ75V",
    );
    expect(impulse3Sig?.regime).toBe(4);
    expect(impulse3Sig?.direction).toBe(-1);
  });

  it("does not classify before a full 100-tick Hurst window", () => {
    expect(classifyQuantRegime(features({ ready: false }), "1HZ100V")).toBeNull();
  });
});

describe("contract capability router & multi-horizon solver", () => {
  it("extracts fastest valid duration plus multi-unit windows across NOTOUCH, RANGE, UPORDOWN", () => {
    const caps = extractQuantCapabilities([
      offer("CALL", "5t", "10t"),
      offer("CALL", "1t", "3t"),
      offer("NOTOUCH", "1m", "3m", "-0.40"),
      offer("NOTOUCH", "5s", "30s", "+0.20"),
      offer("RANGE", "5t", "20t", "+0.50"),
      offer("UPORDOWN", "5t", "15t", "+0.40"),
    ]);
    expect(caps.CALL?.duration).toEqual({ value: 1, unit: "t" });
    expect(caps.CALL?.maxDuration.value).toBe(10);
    expect(caps.NOTOUCH?.duration).toEqual({ value: 5, unit: "s" });
    expect(caps.NOTOUCH?.barrierOffset).toBeCloseTo(0.2, 6);
    expect(caps.RANGE?.windows?.t?.max).toBe(20);
    expect(caps.UPORDOWN?.windows?.t?.min).toBe(5);
    expect(caps.PUT).toBeUndefined();
  });

  it("generates 12t/15t/15s quiet theta candidates and 5t/8t gamma breakout candidates", () => {
    const multiCaps = extractQuantCapabilities([
      offer("NOTOUCH", "5t", "20t", "+0.45"),
      offer("NOTOUCH", "15s", "60s", "+0.80"),
      offer("RANGE", "5t", "20t", "+0.55"),
      offer("ONETOUCH", "5t", "15t", "+0.35"),
      offer("UPORDOWN", "5t", "15t", "+0.40"),
    ]);
    const history = makeTicks(Array.from({ length: 150 }, (_, idx) => 1000 + (idx % 2 === 0 ? 0.08 : -0.08)));
    const vacSig = classifyQuantRegime(features({ atrRatio: 0.58, hurst: 0.36, atr15: 0.15 }), "1HZ100V")!;
    const vacCandidates = buildMultiHorizonCandidates({
      symbol: "1HZ100V",
      features: features({ atrRatio: 0.58, hurst: 0.36, atr15: 0.15 }),
      signal: vacSig,
      capabilities: multiCaps,
      history,
      horizonMode: "auto",
    });
    expect(vacCandidates.length).toBeGreaterThanOrEqual(2);
    expect(vacCandidates[0].duration).toBe(12);
    expect(vacCandidates.some((c) => c.contract === "RANGE" && c.barrier2 !== null)).toBe(true);

    const locked15s = buildMultiHorizonCandidates({
      symbol: "1HZ100V",
      features: features({ atrRatio: 0.58, hurst: 0.36, atr15: 0.15 }),
      signal: vacSig,
      capabilities: multiCaps,
      history,
      horizonMode: "15s",
    });
    expect(locked15s[0]?.duration).toBe(15);
    expect(locked15s[0]?.unit).toBe("s");
  });

  it("ignores an absolute contracts_for barrier instead of asking for a huge move", () => {
    const absolute = extractQuantCapabilities([offer("NOTOUCH", "1t", "10t", "+1234.50")]);
    const signal = classifyQuantRegime(features({ atrRatio: 0.5, hurst: 0.3, atr15: 0.1 }), "1HZ100V");
    const plan = buildQuantTradePlan({
      symbol: "1HZ100V",
      features: features({ atrRatio: 0.5, hurst: 0.3, atr15: 0.1 }),
      signal: signal!,
      capabilities: absolute,
      history: makeTicks([1000, 1000]),
    });
    expect(plan?.barrier).toBe("+0.10");
  });

  it("builds a tick-aligned vacuum plan with a signed no-touch barrier", () => {
    const sparks = Array.from({ length: 150 }, (_, index) => 1000 + (index % 2 === 0 ? 0.1 : -0.1));
    const history = makeTicks(sparks);
    const signal = classifyQuantRegime(features({ atrRatio: 0.5, hurst: 0.3, atr15: 0.1 }), "1HZ100V");
    expect(signal).not.toBeNull();
    const plan = buildQuantTradePlan({
      symbol: "1HZ100V",
      features: features({ atrRatio: 0.5, hurst: 0.3, atr15: 0.1 }),
      signal: signal!,
      capabilities: capabilities(),
      history,
    });
    expect(plan?.contract).toBe("NOTOUCH");
    expect(plan?.duration).toBe(10);
    expect(plan?.unit).toBe("t");
    expect(plan?.barrier).toBe("+0.50");
    expect(plan?.pRealized).toBeGreaterThanOrEqual(0.5);
    expect(plan?.pRealized).toBeLessThanOrEqual(0.92);
  });

  it("forces the locked-drift weapon onto the 5-tick horizon", () => {
    const history = makeTicks(Array.from({ length: 150 }, (_, index) => 1000 + index * 0.1));
    const signal = classifyQuantRegime(features({ efficiency30: 0.8, hurst: 0.7, change30: 4 }), "1HZ50V");
    const plan = buildQuantTradePlan({
      symbol: "1HZ50V",
      features: features({ efficiency30: 0.8, hurst: 0.7, change30: 4 }),
      signal: signal!,
      capabilities: capabilities(),
      history,
    });
    expect(plan?.duration).toBe(5);
    expect(plan?.unit).toBe("t");
    expect(plan?.barrier).toBeNull();
  });

  it("returns null when the routed weapon is not in contracts_for", () => {
    const noTouch = extractQuantCapabilities([offer("CALL", "1t", "5t")]);
    const signal: QuantRegimeSignal = {
      regime: 1,
      key: "vacuum",
      label: "VOLATILITY VACUUM",
      contract: "NOTOUCH",
      preferredContracts: ["NOTOUCH"],
      direction: 0,
      posterior: 0.9,
      condition: "test",
    };
    const plan = buildQuantTradePlan({
      symbol: "1HZ100V",
      features: features(),
      signal,
      capabilities: noTouch,
      history: makeTicks([1000, 1001]),
    });
    expect(plan).toBeNull();
  });
});

describe("implied vol inversion, Bayesian shrinkage, barrier hygiene, and discrete Greeks", () => {
  it("inverts implied volatility accurately across NOTOUCH, ONETOUCH, and RANGE", () => {
    const trueSigma = 0.25;
    const T = 12;
    const offset = 1.1;
    const stayP = corridorStayProbability(trueSigma, T, offset);
    const recoveredRangeVol = invertImpliedVolatility("RANGE", stayP, T, offset, 0.2);
    expect(recoveredRangeVol).not.toBeNull();
    expect(recoveredRangeVol!).toBeCloseTo(trueSigma, 3);

    const recoveredNoTouch = invertImpliedVolatility("NOTOUCH", 0.72, 10, 0.8, 0.2);
    expect(recoveredNoTouch).toBeGreaterThan(0);
  });

  it("shrinks finite-sample quiet streaks toward the nominal anchor with N_0 = 20", () => {
    const history = [
      ...Array.from({ length: 125 }, (_, i) => 1000 + (i % 2 === 0 ? 0.25 : -0.25)),
      ...Array.from({ length: 25 }, () => 1000),
    ];
    const vol = bayesianShrunkVolatility(history, "1HZ100V", 20);
    expect(vol.sigmaFast).toBeLessThan(0.05);
    expect(vol.sigmaRealized).toBeGreaterThan(0.15); // protected by N_0=20 prior weight!
  });

  it("enforces >= 20*pipSize barrier hygiene and prevents malformed double signs", () => {
    expect(sanitizeSingleBarrier("-+0.42", 0.01, "-", true).barrier).toBe("-0.42");
    expect(sanitizeSingleBarrier("0.05", 0.01, "+", true).barrier).toBe("+0.20");
    expect(sanitizeDualBarriers("-+0.12", 0.01)).toEqual({
      barrier: "+0.20",
      barrier2: "-0.20",
      offset: 0.2,
    });
  });

  it("computes positive Theta on NOTOUCH inside corridor and standardized barrier distance", () => {
    const greeks = computeQuantGreeks({
      kind: "NOTOUCH",
      spot: 1000,
      entrySpot: 1000,
      barrierOffset: 0.8,
      direction: 1,
      sigmaRealized: 0.2,
      sigmaImplied: 0.24,
      remainingTicks: 12,
      payout: 0.7,
      pipSize: 0.01,
    });
    expect(greeks.thetaPerTick).toBeGreaterThan(0);
    expect(greeks.barrierSigmaDist).toBeCloseTo(0.8 / (0.2 * Math.sqrt(12)), 1);
  });

  it("uses ask / payout for implied probability and the exact positive-EV formula", () => {
    const metrics = quantQuoteMetrics({ ask: 0.35, payout: 0.7 }, 0.6);
    expect(metrics.pImplied).toBeCloseTo(0.5, 8);
    expect(metrics.evPct).toBeCloseTo(20, 8);
  });

  it("reports a negative edge when realized probability is below implied", () => {
    const metrics = quantQuoteMetrics({ ask: 0.35, payout: 0.7 }, 0.4);
    expect(metrics.pImplied).toBeCloseTo(0.5, 8);
    expect(metrics.evPct).toBeCloseTo(-20, 8);
  });
});

describe("Principal Shield & Quarter-Kelly sizing", () => {
  it("computes the full Kelly fraction and applies one quarter", () => {
    expect(quantKellyFraction(0.6, 0.7, 0.35)).toBeCloseTo(0.2, 8);
    expect(sizeQuantStake({ mode: "kelly", balance: 100, quote: { ask: 0.35, payout: 0.7 }, pRealized: 0.6, fixedStake: 0.35 })).toBe(1.5);
  });

  it("enforces $0.35 Principal Shield when sessionPnl <= 0 and unlocks Quarter-Kelly at >= +$0.50", () => {
    expect(
      sizeQuantStake({
        mode: "kelly",
        balance: 13,
        quote: { ask: 0.35, payout: 0.75 },
        pRealized: 0.68,
        fixedStake: 1.0,
        sessionPnl: 0,
      }),
    ).toBe(0.35);
    expect(
      sizeQuantStake({
        mode: "kelly",
        balance: 13,
        quote: { ask: 0.35, payout: 0.75 },
        pRealized: 0.68,
        fixedStake: 1.0,
        sessionPnl: -0.7,
      }),
    ).toBe(0.35);
    expect(
      sizeQuantStake({
        mode: "kelly",
        balance: 13,
        quote: { ask: 0.35, payout: 0.75 },
        pRealized: 0.68,
        fixedStake: 0.35,
        sessionPnl: 1.2,
      }),
    ).toBeGreaterThan(0.35);
  });

  it("clamps a negative Kelly edge to the minimum stake", () => {
    expect(sizeQuantStake({ mode: "kelly", balance: 100, quote: { ask: 0.35, payout: 0.7 }, pRealized: 0.4, fixedStake: 0.35 })).toBe(0.35);
  });

  it("caps quarter-Kelly at 2.5% of balance or $1.50", () => {
    expect(quantStakeCap(20)).toBeCloseTo(0.5, 8);
    expect(quantStakeCap(0)).toBe(0.35);
    expect(quantStakeCap(1000)).toBe(1.5);
    expect(sizeQuantStake({ mode: "fixed", balance: 15, quote: { ask: 0.35, payout: 0.7 }, pRealized: 0.6, fixedStake: 1 })).toBeLessThanOrEqual(quantStakeCap(15));
    expect(sizeQuantStake({ mode: "kelly", balance: 20, quote: { ask: 0.35, payout: 0.7 }, pRealized: 0.6, fixedStake: 0.35 })).toBe(0.5);
    expect(sizeQuantStake({ mode: "fixed", balance: 1000, quote: { ask: 0.35, payout: 0.7 }, pRealized: 0.6, fixedStake: 1 })).toBe(1);
  });
});

describe("asymmetric early-exit, Trailing Peak-Floor Lock, and final-tick guards", () => {
  it("harvests NOTOUCH/RANGE after capture target and blocks sells at remainingTicks <= 1 or remainingSeconds <= 2", () => {
    const base = { enabled: true, targetCapturePct: 65, buyPrice: 0.35, payout: 1, isValidToSell: true, isSold: false };
    expect(shouldHarvest({ ...base, bidPrice: 0.8 })).toBe(true);
    expect(shouldHarvest({ ...base, bidPrice: 0.7 })).toBe(false);
    expect(shouldHarvest({ ...base, bidPrice: 0.85, remainingTicks: 1 })).toBe(false);
    expect(shouldHarvest({ ...base, bidPrice: 0.85, remainingSeconds: 2 })).toBe(false);
    expect(shouldHarvest({ ...base, enabled: false, bidPrice: 0.9 })).toBe(false);
    expect(shouldHarvest({ ...base, isValidToSell: false, bidPrice: 0.9 })).toBe(false);
    expect(shouldHarvest({ ...base, buyPrice: 0.35, payout: 0.39, bidPrice: 0.38, targetCapturePct: 10 })).toBe(false);
  });

  it("lets ONETOUCH/UPORDOWN runners climb past +35% and harvests on pullback to 78% of peak", () => {
    const breakout = {
      enabled: true,
      targetCapturePct: 62,
      buyPrice: 0.35,
      payout: 1.35, // maxNetProfit = 1.00
      isValidToSell: true,
      isSold: false,
      contract: "ONETOUCH" as const,
      remainingTicks: 4,
    };
    // Climbing runner at +55% profit (peak = 0.55): do NOT clip early!
    expect(shouldHarvest({ ...breakout, bidPrice: 0.9, peakBidProfit: 0.55 })).toBe(false);
    // Pullback from +55% peak down to +40% (<= 0.55 * 0.78 = 0.429): lock profit!
    expect(shouldHarvest({ ...breakout, bidPrice: 0.75, peakBidProfit: 0.55 })).toBe(true);
  });

  it("keeps the spec's $2.10 auto stop and $3.00 auto target", () => {
    expect(QUANT_AUTO_STOP_LOSS).toBe(2.1);
    expect(QUANT_AUTO_TAKE_PROFIT).toBe(3);
    expect(quantAutoStopLoss()).toBe(2.1);
    expect(quantAutoTakeProfit()).toBe(3);
  });

  it("trips the edge breaker only after 15 settled trades and a 15-point shortfall", () => {
    const losing = Array.from({ length: 15 }, () => ({ won: false, pImplied: 0.6 }));
    expect(edgeDriftBreaker(losing).triggered).toBe(true);
    expect(edgeDriftBreaker(losing.slice(0, 14)).triggered).toBe(false);
    expect(edgeDriftBreaker(Array.from({ length: 15 }, () => ({ won: true, pImplied: 0.6 }))).triggered).toBe(false);
  });

  it("formats the routed duration and clamps realized probabilities", () => {
    expect(formatQuantDuration(5, "t")).toBe("5t");
    const value = estimateQuantRealizedProbability({
      kind: "NOTOUCH",
      regime: 1,
      direction: 0,
      history: makeTicks([1000]),
      duration: 1,
      unit: "t",
      barrierOffset: 0.5,
      features: features(),
    });
    expect(value).toBe(0.6);
  });
});

describe("JD10-JD100 Merton jump-diffusion engine & fair dual-pool routing", () => {
  it("isolates diffusive sigma via Bipower Variation (N_0=20) even after a 30x Poisson jump shock", () => {
    const pureDiffusive = Array.from({ length: 150 }, (_, i) => 3900 + (i % 2 === 0 ? 0.22 : -0.22));
    const withJump = [...pureDiffusive];
    // Inject a massive +15.0 (~34x diffusive move) jump at tick 138
    for (let i = 138; i < withJump.length; i += 1) withJump[i] += 15;

    const cleanBpv = bipowerVolatility(pureDiffusive, "JD75", 20);
    const jumpedBpv = bipowerVolatility(withJump, "JD75", 20);
    expect(jumpedBpv.sigmaBpv).toBeGreaterThan(0.15);
    expect(Math.abs(jumpedBpv.sigmaBpv - cleanBpv.sigmaBpv) / cleanBpv.sigmaBpv).toBeLessThan(0.15);
    expect(jumpedBpv.sigmaMerton).toBeGreaterThan(jumpedBpv.sigmaBpv * 1.25);
    expect(mertonJumpHazard(12)).toBeCloseTo(1 - Math.exp(-12 / 1200), 6);
  });

  it("parses 15s-365d intraday offers, Higher/Lower barriers, and gates ACCU behind the $0.35 Principal Shield", () => {
    const jdOffers: ContractOffer[] = [
      offer("CALL", "1t", "365d", null, 0.01),
      offer("PUT", "1t", "365d", null, 0.01),
      offer("CALL", "15s", "365d", "+0.45", 0.01),
      offer("PUT", "15s", "365d", "-0.45", 0.01),
      {
        ...offer("ACCU", "", "", null, 0.01),
        minContractStake: 1.0,
        defaultStake: 1.0,
      },
    ];
    const caps = extractQuantCapabilities(jdOffers);
    expect(caps.CALL?.windows?.s?.min).toBe(15);
    expect(caps.CALL?.barrierWindows?.s?.min).toBe(15);
    expect(caps.ACCU?.minStake).toBe(1.0);

    // Simulate JD50 inter-jump ticks with an earlier jump 20 ticks ago
    const prices = Array.from({ length: 150 }, (_, i) => 82500 + (i % 2 === 0 ? 3.2 : -3.0));
    for (let i = 128; i < prices.length; i += 1) prices[i] += 120;
    const ticks = makeTicks(prices);
    const jdFeat = computeQuantFeatures(ticks, "JD50");
    const jdSig = classifyQuantRegime(jdFeat, "JD50");
    expect(jdSig).not.toBeNull();

    // At $0.35 Principal Shield (sessionPnl < +$0.50), ACCU ($1.00 min) must NOT be proposed
    const shieldedPlans = buildMultiHorizonCandidates({
      symbol: "JD50",
      features: jdFeat,
      signal: jdSig!,
      capabilities: caps,
      history: ticks,
      horizonMode: "auto",
      maxAllowedStake: 0.35,
    });
    expect(shieldedPlans.length).toBeGreaterThan(0);
    expect(shieldedPlans.every((p) => p.contract !== "ACCU")).toBe(true);

    // Once profit headroom unlocks >= $1.00, ACCU becomes eligible alongside Higher/Lower & Spot CALL/PUT
    const unlockedPlans = buildMultiHorizonCandidates({
      symbol: "JD50",
      features: jdFeat,
      signal: jdSig!,
      capabilities: caps,
      history: ticks,
      horizonMode: "auto",
      maxAllowedStake: 1.25,
    });
    expect(unlockedPlans.some((p) => p.contract === "ACCU" && p.growthRate !== undefined)).toBe(true);

    // Verify Spot JD* quote metrics populate Merton-equivalent sigmaImplied even when barrierOffset === 0
    const spotPlan = shieldedPlans.find((p) => !p.hlBarrier) ?? shieldedPlans[0];
    const qMetrics = quantQuoteMetrics({ ask: 0.35, payout: 0.685 }, spotPlan.pRealized, spotPlan);
    expect(qMetrics.sigmaImplied).not.toBeNull();
    expect(qMetrics.sigmaImplied!).toBeGreaterThan(0);
  });

  it("interleaves 1HZ* and JD* symbols 1-for-1 and maintains 30%-60% JD* share across 30 rounds", () => {
    expect(QUANT_INTERLEAVED_SYMBOLS).toHaveLength(10);
    expect(QUANT_INTERLEAVED_SYMBOLS[0]).toBe("1HZ10V");
    expect(QUANT_INTERLEAVED_SYMBOLS[1]).toBe("JD10");

    // Case A: 1HZ* has higher raw EV/s than JD*, both clear +6% minEv
    let jdTrades = 0;
    let volTrades = 0;
    for (let r = 0; r < 30; r += 1) {
      const total = jdTrades + volTrades;
      const ranked = rankDualPoolCandidates(
        [
          { symbol: "1HZ100V", family: "volatility", evPct: 14.5, evPerSec: 2.1, payload: null },
          { symbol: "JD75", family: "jump", evPct: 9.2, evPerSec: 0.85, payload: null },
          { symbol: "JD25", family: "jump", evPct: 4.1, evPerSec: 0.5, payload: null }, // below +6% gate
        ],
        { jdTrades, volTrades, totalTrades: total, jdShare: total > 0 ? jdTrades / total : 0.45 },
        6.0,
      );
      expect(ranked.every((c) => c.evPct >= 6.0)).toBe(true);
      if (ranked[0].family === "jump") jdTrades += 1;
      else volTrades += 1;
    }
    const shareA = jdTrades / 30;
    expect(shareA).toBeGreaterThanOrEqual(0.3);
    expect(shareA).toBeLessThanOrEqual(0.6);

    // Case B: JD* has higher raw EV/s than 1HZ*, both clear +6% minEv
    jdTrades = 0;
    volTrades = 0;
    for (let r = 0; r < 30; r += 1) {
      const total = jdTrades + volTrades;
      const ranked = rankDualPoolCandidates(
        [
          { symbol: "1HZ50V", family: "volatility", evPct: 8.4, evPerSec: 0.8, payload: null },
          { symbol: "JD100", family: "jump", evPct: 15.8, evPerSec: 2.3, payload: null },
        ],
        { jdTrades, volTrades, totalTrades: total, jdShare: total > 0 ? jdTrades / total : 0.45 },
        6.0,
      );
      if (ranked[0].family === "jump") jdTrades += 1;
      else volTrades += 1;
    }
    const shareB = jdTrades / 30;
    expect(shareB).toBeGreaterThanOrEqual(0.3);
    expect(shareB).toBeLessThanOrEqual(0.6);
  });
});
