import { clampNum } from "./mt5MathAndProtocol";
import type { MarketTickContext } from "./mt5MathAndProtocol";
import type { Mt5StrategyPlugin, StrategySignal } from "./strategyRegistry";

export const JUMP_UNIVERSE_SYMBOLS = [
  "Jump 10 Index",
  "Jump 25 Index",
  "Jump 50 Index",
  "Jump 75 Index",
  "Jump 100 Index",
] as const;

/**
 * Flagship Strategy 01 — Poisson Shock Liquidity-Vacuum Recoil
 *
 * First-Principles Microstructure Edge:
 * Deriv Jump CFDs superimpose a memoryless Poisson jump process (~3 jumps/hr = 1/1200 s^-1,
 * ~30x median diffusive step) onto continuous Brownian diffusion. On the jump tick (t_0),
 * quote-protection widens the bid-ask spread transiently. Once 2..7 ticks elapse, spread
 * re-compresses toward its median while microstructural overshoot stalls and partially recoils.
 * Because the Poisson jump hazard is memoryless, the probability of an adverse repeat jump
 * over the short diffusive harvest window (<60s) is <2.5%.
 */
export function createJumpLiquidityVacuumStrategy(): Mt5StrategyPlugin {
  const params = {
    minPostShockTicks: 2,
    maxPostShockTicks: 7,
    maxSpreadRatio: 1.38,
    minRecoilRatio: 0.015,
    maxRecoilRatio: 0.42,
    slAtrMult: 2.1,
  };

  return {
    id: "jump-liquidity-vacuum",
    name: "Poisson Shock Liquidity-Vacuum Recoil",
    tagline: "Post-jump spread-recompression recoil fade across Jump 10–100",
    origin: "builtin",
    mathThesis:
      "Compound Poisson jumps (~3/hr, ~30x median tick step) create a transient liquidity vacuum and spread spike at t_0. Waiting 2–7 ticks until spreadRatio <= 1.38 and verifying initial stall/recoil (1.5%–42% off the post-jump extreme) harvests post-shock mean reversion while immediate adverse re-jump hazard is 1 - exp(-dt * lambda / 2) < 2.5%.",
    regimeFilter:
      "Jump 10–100 only; warm tick buffer (>=22 ticks); 2 <= ticksSinceShock <= 7; spreadRatio <= 1.38; 0.015 <= recoilRatio <= 0.42.",
    invalidationCondition:
      "Aborts if spread remains dilated (spreadRatio > 1.38), if price is still printing fresh post-shock extremes (recoilRatio < 0.015), or if >42% of the jump already retraced. Hard server SL sits 2.1x ATR_15 beyond bid/ask.",
    rrGeometry:
      "Constant $0.50 risk_usd | SL = max(2.1x ATR_15, 4x spread) | TP = 2.4R ($1.20 reward, 29.4% breakeven win rate).",
    targetSymbols: [...JUMP_UNIVERSE_SYMBOLS],
    enabled: true,
    riskUsd: 0.5,
    rewardToRisk: 2.4,
    cooldownMs: 4500,
    params,
    evaluate(ctx: MarketTickContext): StrategySignal | null {
      if (!ctx.ready || ctx.family !== "jump") return null;
      if (!this.targetSymbols.includes(ctx.symbol)) return null;

      const minTicks = Number(this.params.minPostShockTicks ?? 2);
      const maxTicks = Number(this.params.maxPostShockTicks ?? 7);
      const maxSpreadRatio = Number(this.params.maxSpreadRatio ?? 1.38);
      const minRecoil = Number(this.params.minRecoilRatio ?? 0.015);
      const maxRecoil = Number(this.params.maxRecoilRatio ?? 0.42);
      const slAtrMult = Number(this.params.slAtrMult ?? 2.1);

      if (ctx.ticksSinceShock === null) return null;
      if (ctx.ticksSinceShock < minTicks || ctx.ticksSinceShock > maxTicks) return null;
      if (ctx.shockDirection === 0) return null;
      if (ctx.spreadRatio > maxSpreadRatio) return null;
      if (ctx.recoilRatio < minRecoil || ctx.recoilRatio > maxRecoil) return null;

      // Fade the overextended Poisson shock once spread normalizes and recoil initiates
      const side = ctx.shockDirection > 0 ? "sell" : "buy";
      const spreadQuality = clampNum(1.45 - ctx.spreadRatio, 0.05, 0.6);
      const recoilQuality = clampNum(1 - Math.abs(ctx.recoilRatio - 0.14) / 0.3, 0.1, 0.95);
      const confidence = Number(clampNum(0.55 + 0.35 * spreadQuality + 0.15 * recoilQuality, 0.5, 0.97).toFixed(2));

      return {
        strategyId: this.id,
        strategyName: this.name,
        symbol: ctx.symbol,
        side,
        slAtrMult,
        rewardToRisk: this.rewardToRisk,
        confidence,
        telemetryBadge: `t+${ctx.ticksSinceShock} | sprd ${ctx.spreadRatio.toFixed(2)}x | recoil ${(ctx.recoilRatio * 100).toFixed(1)}%`,
        reason: `Post-jump liquidity vacuum stabilized (${ctx.ticksSinceShock}t post-shock, spread ${ctx.spreadRatio.toFixed(2)}x median, recoil ${(ctx.recoilRatio * 100).toFixed(1)}%).`,
      };
    },
  };
}
