import { clampNum } from "./mt5MathAndProtocol";
import type { MarketTickContext } from "./mt5MathAndProtocol";
import type { Mt5StrategyPlugin, StrategySignal } from "./strategyRegistry";

export const CONVEX_JUMP_SYMBOLS = [
  "Jump 25 Index",
  "Jump 50 Index",
  "Jump 75 Index",
  "Jump 100 Index",
] as const;

/**
 * Flagship Strategy 02 — Merton Inter-Jump Asymmetric Convexity Snare
 *
 * First-Principles Microstructure Edge:
 * Under Merton jump-diffusion dS/S = mu*dt + sigma_BPV*dW + J*dN executed as a linear CFD
 * with tight 1.8x ATR_15 SL (-1R = -$0.50) and wide 3.2R TP (+$1.60), diffusive losses are
 * bounded while any favorable ~30x Poisson jump leaps straight into the +3.2R take-profit.
 * Entering during calm inter-jump compression aligned with jump-scrubbed path efficiency and
 * persistent rescaled-range Hurst (>0.52) captures positive drift + positive jump convexity.
 */
export function createMertonConvexitySnareStrategy(): Mt5StrategyPlugin {
  const params = {
    minCalmTicks: 30,
    maxDiffusiveAtrRatio: 0.94,
    maxSpreadRatio: 1.22,
    maxSpreadToAtr: 0.34,
    minDiffusiveEfficiency: 0.48,
    minHurstProxy: 0.52,
    maxKurtosisRatio: 2.2,
    slAtrMult: 1.8,
  };

  return {
    id: "merton-convexity-snare",
    name: "Merton Inter-Jump Convexity Snare",
    tagline: "Calm-diffusion persistent drift entry with 3.2R Poisson jump convexity",
    origin: "builtin",
    mathThesis:
      "Separates continuous Bipower Variation (sigma_BPV) from Poisson jump shocks. During calm inter-jump pockets (diffusiveAtrRatio <= 0.94, kurtosis <= 2.2) with persistent jump-scrubbed drift (Efficiency_20 >= 0.48, R/S Hurst >= 0.52), a tight 1.8x ATR_15 stop pairs with a 3.2R target—requiring only 23.8% hit rate while harvesting favorable 30x jump windfalls.",
    regimeFilter:
      "Jump 25–100; ticksSinceShock === null or >= 30; diffusiveAtrRatio <= 0.94; diffusiveEfficiency20 >= 0.48; hurstProxy >= 0.52; spreadRatio <= 1.22.",
    invalidationCondition:
      "Blocks entry during post-shock turbulence (<30 ticks after jump), elevated tail kurtosis (>2.2), noisy chop (Hurst < 0.52 or Efficiency_20 < 0.48), or wide spread drag (spreadToAtr > 0.34).",
    rrGeometry:
      "Constant $0.50 risk_usd | SL = max(1.8x ATR_15, 4x spread) | TP = 3.2R ($1.60 reward, 23.8% breakeven win rate).",
    targetSymbols: [...CONVEX_JUMP_SYMBOLS],
    enabled: true,
    riskUsd: 0.5,
    rewardToRisk: 3.2,
    cooldownMs: 6000,
    params,
    evaluate(ctx: MarketTickContext): StrategySignal | null {
      if (!ctx.ready || ctx.family !== "jump") return null;
      if (!this.targetSymbols.includes(ctx.symbol)) return null;

      const minCalmTicks = Number(this.params.minCalmTicks ?? 30);
      const maxDiffRatio = Number(this.params.maxDiffusiveAtrRatio ?? 0.94);
      const maxSpreadRatio = Number(this.params.maxSpreadRatio ?? 1.22);
      const maxSpreadToAtr = Number(this.params.maxSpreadToAtr ?? 0.34);
      const minEff = Number(this.params.minDiffusiveEfficiency ?? 0.48);
      const minHurst = Number(this.params.minHurstProxy ?? 0.52);
      const maxKurt = Number(this.params.maxKurtosisRatio ?? 2.2);
      const slAtrMult = Number(this.params.slAtrMult ?? 1.8);

      if (ctx.ticksSinceShock !== null && ctx.ticksSinceShock < minCalmTicks) return null;
      if (ctx.diffusiveAtrRatio > maxDiffRatio) return null;
      if (ctx.spreadRatio > maxSpreadRatio || ctx.spreadToAtr > maxSpreadToAtr) return null;
      if (ctx.bipowerKurtosisRatio > maxKurt) return null;
      if (ctx.diffusiveEfficiency20 < minEff || ctx.hurstProxy < minHurst) return null;
      if (Math.abs(ctx.diffusiveNet20) <= 1e-9) return null;

      const side = ctx.diffusiveNet20 > 0 ? "buy" : "sell";
      const confidence = Number(
        clampNum(
          0.52 + (ctx.diffusiveEfficiency20 - minEff) * 0.55 + (ctx.hurstProxy - 0.5) * 0.6,
          0.52,
          0.95
        ).toFixed(2)
      );

      return {
        strategyId: this.id,
        strategyName: this.name,
        symbol: ctx.symbol,
        side,
        slAtrMult,
        rewardToRisk: this.rewardToRisk,
        confidence,
        telemetryBadge: `eff ${(ctx.diffusiveEfficiency20 * 100).toFixed(0)}% | H ${ctx.hurstProxy.toFixed(2)} | dATR ${ctx.diffusiveAtrRatio.toFixed(2)}`,
        reason: `Calm inter-jump persistence (Eff20 ${(ctx.diffusiveEfficiency20 * 100).toFixed(0)}%, Hurst ${ctx.hurstProxy.toFixed(2)}, dATR ${ctx.diffusiveAtrRatio.toFixed(2)}x) armed for 3.2R convexity.`,
      };
    },
  };
}
