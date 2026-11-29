import { clampNum } from "./mt5MathAndProtocol";
import type { MarketTickContext } from "./mt5MathAndProtocol";
import type { Mt5StrategyPlugin, StrategySignal } from "./strategyRegistry";

export const VOL1S_UNIVERSE_SYMBOLS = [
  "Volatility 10 (1s) Index",
  "Volatility 25 (1s) Index",
  "Volatility 50 (1s) Index",
  "Volatility 75 (1s) Index",
  "Volatility 100 (1s) Index",
] as const;

/**
 * Flagship Strategy 03 — GBM Variance-Compression Impulse Ignition
 *
 * First-Principles Microstructure Edge:
 * Volatility 10–100 (1s) CFDs evolve as pure continuous constant-parameter geometric Brownian
 * motion (1 tick/s) with stable tight spreads. Short-window realized step amplitude (ATR_15)
 * experiences finite-sample compression pockets below baseline ATR_100 (priorCompressionRatio <= 0.80).
 * Sizing 1R off compressed variance just as a high-efficiency 4-tick impulse (efficiency4 >= 0.72,
 * |impulse_4| / priorATR_15 >= 2.05) ignites outward captures variance reversion toward ATR_100
 * with minimal spread-to-stop drag.
 */
export function createVolVarianceIgnitionStrategy(): Mt5StrategyPlugin {
  const params = {
    maxCompressionRatio: 0.8,
    minImpulseMult: 2.05,
    minEfficiency4: 0.72,
    maxSpreadToAtr: 0.3,
    slAtrMult: 1.65,
  };

  return {
    id: "vol-variance-ignition",
    name: "GBM Variance-Compression Ignition",
    tagline: "Tight-stop 4-tick directional expansion out of compressed ATR_15 pockets on Vol (1s)",
    origin: "builtin",
    mathThesis:
      "On continuous 1s GBM indices, finite-sample variance compression (priorATR_15 / ATR_100 <= 0.80) shrinks 1R stop distance in points while broker spread stays anchored. Firing only on a monotonic 4-tick ignition impulse (|impulse_4| >= 2.05x priorATR_15, path efficiency >= 72%, spread/ATR_15 <= 0.30) captures variance expansion back to ATR_100 at 2.25R.",
    regimeFilter:
      "Volatility 10–100 (1s) only; warm buffer (>=22 ticks); priorCompressionRatio <= 0.80; impulse4VsPriorAtr >= 2.05; efficiency4 >= 0.72; spreadToAtr <= 0.30.",
    invalidationCondition:
      "Inactive whenever realized short-term variance is already expanded (priorCompressionRatio > 0.80), 4-tick flow is overlapping/choppy (efficiency4 < 0.72), or spread exceeds 30% of ATR_15.",
    rrGeometry:
      "Constant $0.50 risk_usd | SL = max(1.65x ATR_15, 4x spread) | TP = 2.25R ($1.13 reward, 30.8% breakeven win rate).",
    targetSymbols: [...VOL1S_UNIVERSE_SYMBOLS],
    enabled: true,
    riskUsd: 0.5,
    rewardToRisk: 2.25,
    cooldownMs: 3500,
    params,
    evaluate(ctx: MarketTickContext): StrategySignal | null {
      if (!ctx.ready || ctx.family !== "vol1s") return null;
      if (!this.targetSymbols.includes(ctx.symbol)) return null;

      const maxComp = Number(this.params.maxCompressionRatio ?? 0.8);
      const minImpulse = Number(this.params.minImpulseMult ?? 2.05);
      const minEff4 = Number(this.params.minEfficiency4 ?? 0.72);
      const maxSpreadToAtr = Number(this.params.maxSpreadToAtr ?? 0.3);
      const slAtrMult = Number(this.params.slAtrMult ?? 1.65);

      if (ctx.priorCompressionRatio > maxComp) return null;
      if (ctx.impulse4VsPriorAtr < minImpulse) return null;
      if (ctx.efficiency4 < minEff4) return null;
      if (ctx.spreadToAtr > maxSpreadToAtr) return null;
      if (Math.abs(ctx.impulse4) <= 1e-9) return null;

      const side = ctx.impulse4 > 0 ? "buy" : "sell";
      const squeezeScore = clampNum((maxComp - ctx.priorCompressionRatio) / 0.35, 0, 1);
      const impulseScore = clampNum((ctx.impulse4VsPriorAtr - minImpulse) / 2.0, 0, 1);
      const confidence = Number(clampNum(0.56 + 0.22 * squeezeScore + 0.2 * impulseScore, 0.55, 0.96).toFixed(2));

      return {
        strategyId: this.id,
        strategyName: this.name,
        symbol: ctx.symbol,
        side,
        slAtrMult,
        rewardToRisk: this.rewardToRisk,
        confidence,
        telemetryBadge: `sqz ${ctx.priorCompressionRatio.toFixed(2)} | imp ${ctx.impulse4VsPriorAtr.toFixed(2)}x | eff4 ${(ctx.efficiency4 * 100).toFixed(0)}%`,
        reason: `Vol(1s) variance squeeze (${ctx.priorCompressionRatio.toFixed(2)}x ATR100) ignited ${ctx.impulse4VsPriorAtr.toFixed(2)}x priorATR with ${(ctx.efficiency4 * 100).toFixed(0)}% 4-tick efficiency.`,
      };
    },
  };
}
