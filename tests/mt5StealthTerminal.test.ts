import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import App from "@/App";
import Mt5StealthTerminalPage, { formatAuditLogsCsv } from "@/pages/Mt5StealthTerminalPage";
import {
  buildValidatedMarketOrder,
  computeMarketTickContext,
  MT5_SYMBOLS,
  parseBridgeMessage,
  serializeAccountCommand,
  serializeAuthCommand,
  serializeCloseAllCommand,
  serializeSubscribeCommand,
  serializeTelemetryCommand,
  validateBridgeWsUrl,
} from "@/pages/mt5Strategies/mt5MathAndProtocol";
import type { Mt5TickSample } from "@/pages/mt5Strategies/mt5MathAndProtocol";
import { createJumpLiquidityVacuumStrategy } from "@/pages/mt5Strategies/jumpLiquidityVacuumStrategy";
import { createMertonConvexitySnareStrategy } from "@/pages/mt5Strategies/mertonConvexitySnareStrategy";
import { createVolVarianceIgnitionStrategy } from "@/pages/mt5Strategies/volVarianceIgnitionStrategy";
import {
  compileCustomStrategyPlugin,
  createBuiltinStrategies,
  CUSTOM_STRATEGIES_STORAGE_KEY,
  exportCustomStrategiesJson,
  importCustomStrategiesJson,
  loadCustomStrategySpecs,
  saveCustomStrategySpecs,
} from "@/pages/mt5Strategies/strategyRegistry";

function makeTick(symbol: string, mid: number, spread: number, idx: number, digits = 2): Mt5TickSample {
  const half = spread / 2;
  const bid = Number((mid - half).toFixed(digits));
  const ask = Number((mid + half).toFixed(digits));
  return {
    symbol,
    bid,
    ask,
    mid: 0.5 * (bid + ask),
    spread: Number((ask - bid).toFixed(digits)),
    digits,
    timestampMs: 1_700_000_000_000 + idx * 500,
  };
}

describe("Page 10 — Stealth Multi-Device MT5 Operator Terminal & Strategy Engine", () => {
  it("mounts ONLY the Operator Login form while unauthenticated and leaks zero MT5 references on public App route", () => {
    const loginHtml = renderToStaticMarkup(createElement(Mt5StealthTerminalPage));
    expect(loginHtml).toContain('name="username"');
    expect(loginHtml).toContain('autoComplete="username"');
    expect(loginHtml).toContain('type="password"');
    expect(loginHtml).toContain('name="password"');
    expect(loginHtml).toContain('autoComplete="current-password"');
    expect(loginHtml).toContain("Remember on this device");
    expect(loginHtml).not.toContain('checked=""');

    // Trading terminal, Strategy Lab, Panic button & CFD matrix must remain 100% unmounted
    expect(loginHtml).not.toContain("PANIC CLOSE ALL");
    expect(loginHtml).not.toContain("Quantitative Strategy Lab");
    expect(loginHtml).not.toContain("10-Symbol Synthetic CFD Matrix");

    // Public App landing page (#/) must have zero links or mentions of #/op-mt5-7x9k or MT5
    const publicHtml = renderToStaticMarkup(createElement(App));
    expect(publicHtml).not.toContain("op-mt5-7x9k");
    expect(publicHtml).not.toContain("MT5");
  });

  it("Flagship 01 (Poisson Shock Liquidity-Vacuum Recoil) fades stabilized post-jump overshoot and rejects wide-spread shocks", () => {
    const strategy = createJumpLiquidityVacuumStrategy();
    const symbol = "Jump 50 Index";
    const ticks: Mt5TickSample[] = [];
    let mid = 50_000;

    // 45 normal diffusive steps (~1.0 pt amplitude, 0.30 spread)
    for (let i = 0; i < 45; i += 1) {
      mid += i % 2 === 0 ? 1.0 : -0.95;
      ticks.push(makeTick(symbol, mid, 0.3, i));
    }

    // Sudden +32.0 pt Poisson jump shock with 3.00 dilated spread at t_0
    mid += 32.0;
    ticks.push(makeTick(symbol, mid, 3.0, 45));

    // At t_0 (spread dilated, recoil = 0), strategy must NOT fire
    const shockTickCtx = computeMarketTickContext(ticks, symbol)!;
    expect(shockTickCtx.ready).toBe(true);
    expect(strategy.evaluate(shockTickCtx)).toBeNull();

    // Post-jump ticks t+1, t+2, t+3: spread re-compresses back to 0.32 and price stalls/recoils ~2.4 pts (~7.5% of 32 pt jump)
    ticks.push(makeTick(symbol, mid - 0.6, 0.9, 46));
    ticks.push(makeTick(symbol, mid - 1.5, 0.34, 47));
    ticks.push(makeTick(symbol, mid - 2.4, 0.32, 48));

    const stabilizedCtx = computeMarketTickContext(ticks, symbol)!;
    expect(stabilizedCtx.ticksSinceShock).toBe(3);
    expect(stabilizedCtx.spreadRatio).toBeLessThanOrEqual(1.38);
    expect(stabilizedCtx.recoilRatio).toBeGreaterThanOrEqual(0.015);

    const signal = strategy.evaluate(stabilizedCtx);
    expect(signal).not.toBeNull();
    expect(signal?.side).toBe("sell");
    expect(signal?.rewardToRisk).toBe(2.4);

    // If broker spread is still dilated (e.g. 2.5x median), strategy must reject
    const wideSpreadTicks = [...ticks.slice(0, -1), makeTick(symbol, mid - 2.4, 1.2, 48)];
    const wideCtx = computeMarketTickContext(wideSpreadTicks, symbol)!;
    expect(strategy.evaluate(wideCtx)).toBeNull();
  });

  it("Flagship 02 (Merton Inter-Jump Convexity Snare) captures calm persistent diffusive drift at 3.2R and blocks post-shock turbulence", () => {
    const strategy = createMertonConvexitySnareStrategy();
    const symbol = "Jump 75 Index";
    const ticks: Mt5TickSample[] = [];
    let mid = 75_000;

    // First 60 ticks: larger baseline diffusive amplitude (~2.2 pts)
    for (let i = 0; i < 60; i += 1) {
      mid += i % 2 === 0 ? 2.3 : -2.1;
      ticks.push(makeTick(symbol, mid, 0.3, i));
    }
    // Next 25 ticks: calm, compressed, persistent upward diffusive drift (~1.2 pt steps, high efficiency & Hurst)
    for (let i = 60; i < 85; i += 1) {
      mid += i % 4 === 0 ? -0.35 : 1.35;
      ticks.push(makeTick(symbol, mid, 0.28, i));
    }

    const calmCtx = computeMarketTickContext(ticks, symbol)!;
    expect(calmCtx.ticksSinceShock).toBeNull();
    expect(calmCtx.diffusiveAtrRatio).toBeLessThanOrEqual(0.94);
    expect(calmCtx.diffusiveEfficiency20).toBeGreaterThanOrEqual(0.48);
    expect(calmCtx.hurstProxy).toBeGreaterThanOrEqual(0.52);

    const sig = strategy.evaluate(calmCtx);
    expect(sig).not.toBeNull();
    expect(sig?.side).toBe("buy");
    expect(sig?.rewardToRisk).toBe(3.2);
    expect(strategy.riskUsd).toBe(0.5);

    // Injecting a recent jump shock (<30 ticks ago) must block entry
    const shockedTicks = [...ticks, makeTick(symbol, mid + 45, 0.3, 86), makeTick(symbol, mid + 45.5, 0.3, 87)];
    const postShockCtx = computeMarketTickContext(shockedTicks, symbol)!;
    expect(strategy.evaluate(postShockCtx)).toBeNull();
  });

  it("Flagship 03 (GBM Variance-Compression Ignition) fires on 4-tick breakout from compressed Vol(1s) pocket", () => {
    const strategy = createVolVarianceIgnitionStrategy();
    const symbol = "Volatility 50 (1s) Index";
    const ticks: Mt5TickSample[] = [];
    let mid = 12_000;

    // 65 baseline ticks (~2.4 pt step)
    for (let i = 0; i < 65; i += 1) {
      mid += i % 2 === 0 ? 2.4 : -2.35;
      ticks.push(makeTick(symbol, mid, 0.2, i));
    }
    // 16 compressed variance ticks (~1.1 pt step => priorATR_15 / ATR_100 < 0.80)
    for (let i = 65; i < 81; i += 1) {
      mid += i % 2 === 0 ? 1.05 : -1.0;
      ticks.push(makeTick(symbol, mid, 0.2, i));
    }
    // 4-tick clean downward ignition impulse (-1.0 * 4 = -4.0 pts > 2.05 * priorATR_15, efficiency4 = 1.0)
    for (let i = 81; i < 85; i += 1) {
      mid -= 1.15;
      ticks.push(makeTick(symbol, mid, 0.2, i));
    }

    const ctx = computeMarketTickContext(ticks, symbol)!;
    expect(ctx.priorCompressionRatio).toBeLessThanOrEqual(0.8);
    expect(ctx.impulse4VsPriorAtr).toBeGreaterThanOrEqual(2.05);
    expect(ctx.efficiency4).toBeGreaterThanOrEqual(0.72);

    const sig = strategy.evaluate(ctx);
    expect(sig).not.toBeNull();
    expect(sig?.side).toBe("sell");
    expect(sig?.rewardToRisk).toBe(2.25);

    // Builtin registry includes all 3 distinct strategies
    expect(createBuiltinStrategies()).toHaveLength(3);
  });

  it("compiles, evaluates, persists, and exports/imports custom strategies across all 5 primitives", () => {
    const storeMap = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storeMap.set(k, v);
      },
    };

    const symbol = "Jump 25 Index";
    const ticks: Mt5TickSample[] = [];
    let mid = 25_000;
    for (let i = 0; i < 40; i += 1) {
      mid += i % 2 === 0 ? 1.0 : -0.95;
      ticks.push(makeTick(symbol, mid, 0.25, i));
    }
    mid += 22.0; // 22x shock step
    ticks.push(makeTick(symbol, mid, 0.28, 40));

    const shockCtx = computeMarketTickContext(ticks, symbol)!;

    // 1. jump_shock_multiple (mean_reversion fades +22 shock -> sell)
    const shockFade = compileCustomStrategyPlugin({
      id: "cust-shock",
      name: "Shock Fade",
      tagline: "",
      targetSymbols: [symbol],
      primitive: "jump_shock_multiple",
      threshold: 12,
      secondaryThreshold: 1.5,
      directionMode: "mean_reversion",
      enabled: true,
      riskUsd: 0.5,
      slAtrMult: 2.0,
      rewardToRisk: 2.5,
      cooldownMs: 3000,
    });
    expect(shockFade.evaluate(shockCtx)?.side).toBe("sell");

    // 2. bipower_kurtosis_surge (continuation follows +22 surge -> buy)
    const kurtCont = compileCustomStrategyPlugin({
      id: "cust-kurt",
      name: "Kurtosis Surge",
      tagline: "",
      targetSymbols: [symbol],
      primitive: "bipower_kurtosis_surge",
      threshold: 2.0,
      secondaryThreshold: 1.8,
      directionMode: "continuation",
      enabled: true,
      riskUsd: 0.5,
      slAtrMult: 1.8,
      rewardToRisk: 2.0,
      cooldownMs: 3000,
    });
    expect(kurtCont.evaluate(shockCtx)?.side).toBe("buy");

    // 3. post_shock_stabilization on t+2
    ticks.push(makeTick(symbol, mid - 0.5, 0.26, 41));
    ticks.push(makeTick(symbol, mid - 0.8, 0.26, 42));
    const postCtx = computeMarketTickContext(ticks, symbol)!;
    const postStab = compileCustomStrategyPlugin({
      id: "cust-post",
      name: "Post-Shock Window",
      tagline: "",
      targetSymbols: [symbol],
      primitive: "post_shock_stabilization",
      threshold: 5,
      secondaryThreshold: 1.4,
      directionMode: "mean_reversion",
      enabled: true,
      riskUsd: 0.5,
      slAtrMult: 1.9,
      rewardToRisk: 2.3,
      cooldownMs: 4000,
    });
    expect(postStab.evaluate(postCtx)?.side).toBe("sell");

    // 4. Persistence under mt5_custom_strategies_v1 + JSON roundtrip
    saveCustomStrategySpecs(
      [
        {
          id: "saved-excursion",
          name: "Excursion Sniper",
          tagline: "Spread Z-score",
          targetSymbols: ["Volatility 100 (1s) Index"],
          primitive: "spread_normalized_excursion",
          threshold: 1.5,
          secondaryThreshold: 0.5,
          directionMode: "continuation",
          enabled: true,
          riskUsd: 0.5,
          slAtrMult: 1.8,
          rewardToRisk: 2.1,
          cooldownMs: 3500,
        },
      ],
      mockStorage
    );
    expect(storeMap.has(CUSTOM_STRATEGIES_STORAGE_KEY)).toBe(true);
    const loaded = loadCustomStrategySpecs(mockStorage);
    expect(loaded).toHaveLength(1);
    expect(loaded[0].id).toBe("saved-excursion");

    const exported = exportCustomStrategiesJson(loaded);
    const imported = importCustomStrategiesJson(exported);
    expect(imported.ok).toBe(true);
    expect(imported.specs[0].primitive).toBe("spread_normalized_excursion");
  });

  it("enforces Math.max(atr15 * 1.5, spread * 4) slippage guard and exact mt5_bridge.py wire protocol", () => {
    // Buy bracket when spread * 4 dominates atr15 * 1.5
    const buyOrder = buildValidatedMarketOrder({
      symbol: "Jump 25 Index",
      side: "buy",
      bid: 92_450.0,
      ask: 92_453.0, // spread = 3.0 => 4 * spread = 12.0 > 1.5 * atr15 (6.0)
      atr15: 4.0,
      spread: 3.0,
      digits: 2,
      riskUsd: 0.5,
      slAtrMult: 1.8,
      rewardToRisk: 2.0,
    });
    expect(buyOrder).not.toBeNull();
    expect(buyOrder?.action).toBe("market_order");
    expect(buyOrder!.take_profit).toBeGreaterThan(92_453.0);
    expect(buyOrder!.take_profit - 92_453.0).toBeGreaterThanOrEqual(12.0);
    expect(92_450.0 - buyOrder!.stop_loss).toBeGreaterThanOrEqual(12.0);

    // Sell bracket when atr15 * 1.5 dominates spread * 4
    const sellOrder = buildValidatedMarketOrder({
      symbol: "Volatility 75 (1s) Index",
      side: "sell",
      bid: 8_500.25,
      ask: 8_500.5, // spread = 0.25 => 4 * spread = 1.0 < 1.5 * atr15 (15.0)
      atr15: 10.0,
      spread: 0.25,
      digits: 2,
      riskUsd: 0.5,
      slAtrMult: 1.5,
      rewardToRisk: 1.0,
    });
    expect(sellOrder).not.toBeNull();
    expect(sellOrder!.take_profit).toBeLessThan(8_500.25);
    expect(8_500.25 - sellOrder!.take_profit).toBeGreaterThanOrEqual(15.0);
    expect(sellOrder!.stop_loss - 8_500.5).toBeGreaterThanOrEqual(15.0);

    // Exact wire JSON serializers
    expect(JSON.parse(serializeAuthCommand("  ephemeral-unit-test-key  "))).toEqual({
      action: "auth",
      token: "ephemeral-unit-test-key",
    });
    const sub = JSON.parse(serializeSubscribeCommand());
    expect(sub.action).toBe("subscribe");
    expect(sub.interval).toBe(0.5);
    expect(sub.symbols).toEqual(MT5_SYMBOLS);
    expect(sub.symbols).toHaveLength(10);
    expect(JSON.parse(serializeTelemetryCommand()).action).toBe("telemetry");
    expect(JSON.parse(serializeAccountCommand())).toEqual({ action: "account" });
    expect(JSON.parse(serializeCloseAllCommand())).toEqual({ action: "close_all" });

    // URL validator normalizes https:// -> wss://
    expect(validateBridgeWsUrl("https://bridge-unit-test.invalid/ws")).toEqual({
      valid: true,
      normalized: "wss://bridge-unit-test.invalid/ws",
    });

    // Defensive parser handles nested telemetry + error frames + CSV export
    const errFrame = parseBridgeMessage(JSON.stringify({ type: "error", message: "Unauthorized token" }));
    expect(errFrame?.isError).toBe(true);
    expect(errFrame?.authConfirmed).toBe(false);

    const telemetryFrame = parseBridgeMessage(
      JSON.stringify({
        status: "ok",
        data: {
          account: { balance: 100.5, equity: 101.75, margin_free: 99.2 },
          quotes: {
            "Jump 10 Index": { bid: 64100.2, ask: 64100.6, digits: 2 },
          },
          positions: [
            { ticket: 778899, symbol: "Jump 10 Index", type: "buy", volume: 0.01, price_open: 64095.0, profit: 1.25 },
          ],
        },
      })
    );
    expect(telemetryFrame?.isError).toBe(false);
    expect(telemetryFrame?.authConfirmed).toBe(true);
    expect(telemetryFrame?.account?.equity).toBe(101.75);
    expect(telemetryFrame?.ticks).toHaveLength(1);
    expect(telemetryFrame?.positions?.[0].ticket).toBe("778899");

    const csv = formatAuditLogsCsv([
      {
        id: "1",
        timestampIso: "2026-11-29T14:00:00.000Z",
        kind: "ORDER",
        strategyId: "jump-liquidity-vacuum",
        symbol: "Jump 50 Index",
        side: "sell",
        riskUsd: 0.5,
        stopLoss: 50045.2,
        takeProfit: 49980.4,
        detail: 'Validated "recoil" entry',
      },
    ]);
    expect(csv).toContain("timestamp_iso,kind,strategy_id");
    expect(csv).toContain('"Validated ""recoil"" entry"');
  });
});
