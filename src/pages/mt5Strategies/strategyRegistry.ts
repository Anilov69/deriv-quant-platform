import { clampNum, MT5_DEFAULT_RISK_USD, MT5_SYMBOLS } from "./mt5MathAndProtocol";
import type { MarketTickContext, Mt5OrderSide } from "./mt5MathAndProtocol";
import { createJumpLiquidityVacuumStrategy } from "./jumpLiquidityVacuumStrategy";
import { createMertonConvexitySnareStrategy } from "./mertonConvexitySnareStrategy";
import { createVolVarianceIgnitionStrategy } from "./volVarianceIgnitionStrategy";

export const CUSTOM_STRATEGIES_STORAGE_KEY = "mt5_custom_strategies_v1";

export interface StrategySignal {
  strategyId: string;
  strategyName: string;
  symbol: string;
  side: Mt5OrderSide;
  slAtrMult: number;
  rewardToRisk: number;
  confidence: number;
  telemetryBadge: string;
  reason: string;
}

export interface Mt5StrategyPlugin {
  id: string;
  name: string;
  tagline: string;
  origin: "builtin" | "custom";
  mathThesis: string;
  regimeFilter: string;
  invalidationCondition: string;
  rrGeometry: string;
  targetSymbols: string[];
  enabled: boolean;
  riskUsd: number;
  rewardToRisk: number;
  cooldownMs: number;
  params: Record<string, number | string | boolean>;
  evaluate(ctx: MarketTickContext): StrategySignal | null;
}

export interface StrategyTelemetryStats {
  evaluated: number;
  fired: number;
  wins: number;
  losses: number;
  realizedPnl: number;
  lastTriggeredAt: number;
  lastSignalText: string;
}

export function emptyStrategyStats(): StrategyTelemetryStats {
  return {
    evaluated: 0,
    fired: 0,
    wins: 0,
    losses: 0,
    realizedPnl: 0,
    lastTriggeredAt: 0,
    lastSignalText: "Armed — waiting for warm microstructure signal",
  };
}

/* ------------------------------------------------------------------ */
/* Built-in Flagship Registry                                         */
/* ------------------------------------------------------------------ */

export function createBuiltinStrategies(): Mt5StrategyPlugin[] {
  return [
    createJumpLiquidityVacuumStrategy(),
    createMertonConvexitySnareStrategy(),
    createVolVarianceIgnitionStrategy(),
  ];
}

/* ------------------------------------------------------------------ */
/* Composable Quantitative Signal Primitives Engine (+ Add Strategy)  */
/* ------------------------------------------------------------------ */

export type CustomTriggerPrimitive =
  | "jump_shock_multiple"
  | "variance_compression"
  | "spread_normalized_excursion"
  | "post_shock_stabilization"
  | "bipower_kurtosis_surge";

export type CustomDirectionMode = "continuation" | "mean_reversion";

export interface CustomStrategySpec {
  id: string;
  name: string;
  tagline: string;
  targetSymbols: string[];
  primitive: CustomTriggerPrimitive;
  threshold: number;
  secondaryThreshold: number;
  directionMode: CustomDirectionMode;
  enabled: boolean;
  riskUsd: number;
  slAtrMult: number;
  rewardToRisk: number;
  cooldownMs: number;
}

export interface TriggerPrimitiveDescriptor {
  id: CustomTriggerPrimitive;
  label: string;
  thresholdLabel: string;
  defaultThreshold: number;
  minThreshold: number;
  maxThreshold: number;
  step: number;
  secondaryLabel: string;
  defaultSecondary: number;
  formulaSummary: string;
}

export const TRIGGER_PRIMITIVE_CATALOG: readonly TriggerPrimitiveDescriptor[] = [
  {
    id: "jump_shock_multiple",
    label: "Jump-Shock Multiple (|Δmid| / medianStep >= X)",
    thresholdLabel: "Min Shock Multiple (X)",
    defaultThreshold: 12.0,
    minThreshold: 3.0,
    maxThreshold: 60.0,
    step: 0.5,
    secondaryLabel: "Max Spread / Median Spread",
    defaultSecondary: 1.8,
    formulaSummary: "|mid_t - mid_{t-1}| / median(|Δmid|_100) >= X with spreadRatio <= S_max",
  },
  {
    id: "variance_compression",
    label: "Variance Compression Ratio (ATR_fast / ATR_slow <= X)",
    thresholdLabel: "Max Compression Ratio (X)",
    defaultThreshold: 0.78,
    minThreshold: 0.35,
    maxThreshold: 1.05,
    step: 0.02,
    secondaryLabel: "Min 4-Tick Path Efficiency",
    defaultSecondary: 0.68,
    formulaSummary: "priorATR_15 / ATR_100 <= X and |impulse_4| / sum(|Δmid|_4) >= E_min",
  },
  {
    id: "spread_normalized_excursion",
    label: "Spread-Normalized Excursion (|Z_spread| >= X)",
    thresholdLabel: "Min Excursion Z-Score (X)",
    defaultThreshold: 2.2,
    minThreshold: 0.8,
    maxThreshold: 8.0,
    step: 0.1,
    secondaryLabel: "Max Spread / ATR_15",
    defaultSecondary: 0.4,
    formulaSummary: "|cleanMid - SMA_20(cleanMid)| / max(spread, sigma_BPV * sqrt(10)) >= X",
  },
  {
    id: "post_shock_stabilization",
    label: "Post-Shock Stabilization Window (1..N ticks)",
    thresholdLabel: "Max Ticks After Jump (N)",
    defaultThreshold: 6,
    minThreshold: 1,
    maxThreshold: 25,
    step: 1,
    secondaryLabel: "Max Spread / Median Spread",
    defaultSecondary: 1.4,
    formulaSummary: "1 <= ticksSinceShock <= N and spreadRatio <= S_max after >=11x jump shock",
  },
  {
    id: "bipower_kurtosis_surge",
    label: "Bipower Kurtosis Surge (RV_20 / BPV >= X)",
    thresholdLabel: "Min Kurtosis Surge Ratio (X)",
    defaultThreshold: 2.4,
    minThreshold: 1.2,
    maxThreshold: 15.0,
    step: 0.1,
    secondaryLabel: "Max Spread / Median Spread",
    defaultSecondary: 1.5,
    formulaSummary: "RealizedVar_20 / (sigma_BPV^2) >= X with spreadRatio <= S_max",
  },
] as const;

export function getPrimitiveDescriptor(primitive: CustomTriggerPrimitive): TriggerPrimitiveDescriptor {
  return TRIGGER_PRIMITIVE_CATALOG.find((item) => item.id === primitive) ?? TRIGGER_PRIMITIVE_CATALOG[0];
}

function resolveSideFromImpulse(impulseSign: number, mode: CustomDirectionMode): Mt5OrderSide | null {
  if (impulseSign === 0 || !Number.isFinite(impulseSign)) return null;
  if (mode === "continuation") {
    return impulseSign > 0 ? "buy" : "sell";
  }
  return impulseSign > 0 ? "sell" : "buy";
}

export function sanitizeCustomStrategySpec(raw: Partial<CustomStrategySpec>, fallbackId?: string): CustomStrategySpec {
  const validPrimitives: CustomTriggerPrimitive[] = [
    "jump_shock_multiple",
    "variance_compression",
    "spread_normalized_excursion",
    "post_shock_stabilization",
    "bipower_kurtosis_surge",
  ];
  const primitive: CustomTriggerPrimitive = validPrimitives.includes(raw.primitive as CustomTriggerPrimitive)
    ? (raw.primitive as CustomTriggerPrimitive)
    : "variance_compression";
  const desc = getPrimitiveDescriptor(primitive);

  const validSymbolSet = new Set<string>(MT5_SYMBOLS);
  const filteredSymbols = Array.isArray(raw.targetSymbols)
    ? raw.targetSymbols.filter((s): s is string => typeof s === "string" && validSymbolSet.has(s))
    : [];
  const targetSymbols = filteredSymbols.length > 0 ? filteredSymbols : ["Volatility 50 (1s) Index", "Jump 50 Index"];

  const id =
    typeof raw.id === "string" && raw.id.trim().length > 0
      ? raw.id.trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48)
      : fallbackId ?? "custom-" + Date.now().toString(36);

  const name =
    typeof raw.name === "string" && raw.name.trim().length > 0
      ? raw.name.trim().slice(0, 64)
      : "Custom Quant Strategy";

  const directionMode: CustomDirectionMode =
    raw.directionMode === "mean_reversion" ? "mean_reversion" : "continuation";

  const threshold = clampNum(Number(raw.threshold ?? desc.defaultThreshold), desc.minThreshold, desc.maxThreshold);
  const secondaryThreshold = clampNum(Number(raw.secondaryThreshold ?? desc.defaultSecondary), 0.05, 10);
  const riskUsd = Number(clampNum(Number(raw.riskUsd ?? MT5_DEFAULT_RISK_USD), 0.1, 25).toFixed(2));
  const slAtrMult = Number(clampNum(Number(raw.slAtrMult ?? 1.8), 1.5, 6.0).toFixed(2));
  const rewardToRisk = Number(clampNum(Number(raw.rewardToRisk ?? 2.2), 0.9, 8.0).toFixed(2));
  const cooldownMs = Math.round(clampNum(Number(raw.cooldownMs ?? 4000), 500, 120000));

  const tagline =
    typeof raw.tagline === "string" && raw.tagline.trim().length > 0
      ? raw.tagline.trim().slice(0, 110)
      : `${desc.label.split("(")[0].trim()} · ${directionMode === "continuation" ? "Continuation" : "Mean-Reversion"} (${rewardToRisk}R)`;

  return {
    id,
    name,
    tagline,
    targetSymbols,
    primitive,
    threshold,
    secondaryThreshold,
    directionMode,
    enabled: raw.enabled !== false,
    riskUsd,
    slAtrMult,
    rewardToRisk,
    cooldownMs,
  };
}

/**
 * Compiles a declarative CustomStrategySpec into an executable Mt5StrategyPlugin
 * backed by real-time microstructure tick evaluation.
 */
export function compileCustomStrategyPlugin(specInput: CustomStrategySpec): Mt5StrategyPlugin {
  const spec = sanitizeCustomStrategySpec(specInput, specInput.id);
  const desc = getPrimitiveDescriptor(spec.primitive);
  const breakevenPct = ((1 / (1 + spec.rewardToRisk)) * 100).toFixed(1);

  return {
    id: spec.id,
    name: spec.name,
    tagline: spec.tagline,
    origin: "custom",
    mathThesis: `Composable primitive [${desc.formulaSummary}] executing in ${
      spec.directionMode === "continuation" ? "directional continuation" : "counter-shock mean-reversion"
    } mode across ${spec.targetSymbols.length} selected MT5 synthetic CFD symbol(s).`,
    regimeFilter: `${desc.thresholdLabel}: ${spec.threshold} | ${desc.secondaryLabel}: ${spec.secondaryThreshold} | Warm >= 22 ticks.`,
    invalidationCondition: `Blocks execution when spread/volatility gates violate secondary bound (${spec.secondaryThreshold}) or transit buffer < max(1.5x ATR_15, 4x spread).`,
    rrGeometry: `Constant $${spec.riskUsd.toFixed(2)} risk_usd | SL = max(${spec.slAtrMult}x ATR_15, 4x spread) | TP = ${spec.rewardToRisk}R (${breakevenPct}% breakeven).`,
    targetSymbols: [...spec.targetSymbols],
    enabled: spec.enabled,
    riskUsd: spec.riskUsd,
    rewardToRisk: spec.rewardToRisk,
    cooldownMs: spec.cooldownMs,
    params: {
      primitive: spec.primitive,
      threshold: spec.threshold,
      secondaryThreshold: spec.secondaryThreshold,
      directionMode: spec.directionMode,
      slAtrMult: spec.slAtrMult,
    },
    evaluate(ctx: MarketTickContext): StrategySignal | null {
      if (!ctx.ready) return null;
      if (!this.targetSymbols.includes(ctx.symbol)) return null;

      const primitive = (this.params.primitive as CustomTriggerPrimitive) ?? spec.primitive;
      const threshold = Number(this.params.threshold ?? spec.threshold);
      const secondary = Number(this.params.secondaryThreshold ?? spec.secondaryThreshold);
      const mode = (this.params.directionMode as CustomDirectionMode) ?? spec.directionMode;
      const slAtrMult = Number(this.params.slAtrMult ?? spec.slAtrMult);

      if (primitive === "jump_shock_multiple") {
        if (ctx.shockMultiple < threshold || ctx.spreadRatio > secondary) return null;
        const side = resolveSideFromImpulse(Math.sign(ctx.lastStep), mode);
        if (!side) return null;
        return {
          strategyId: this.id,
          strategyName: this.name,
          symbol: ctx.symbol,
          side,
          slAtrMult,
          rewardToRisk: this.rewardToRisk,
          confidence: Number(clampNum(0.55 + (ctx.shockMultiple - threshold) * 0.02, 0.55, 0.95).toFixed(2)),
          telemetryBadge: `shock ${ctx.shockMultiple.toFixed(1)}x | sprd ${ctx.spreadRatio.toFixed(2)}x`,
          reason: `Jump-Shock Multiple ${ctx.shockMultiple.toFixed(1)}x >= ${threshold} (${mode}).`,
        };
      }

      if (primitive === "variance_compression") {
        if (ctx.priorCompressionRatio > threshold || ctx.efficiency4 < secondary) return null;
        const dirSign = Math.sign(ctx.impulse4 !== 0 ? ctx.impulse4 : ctx.diffusiveNet20);
        const side = resolveSideFromImpulse(dirSign, mode);
        if (!side) return null;
        return {
          strategyId: this.id,
          strategyName: this.name,
          symbol: ctx.symbol,
          side,
          slAtrMult,
          rewardToRisk: this.rewardToRisk,
          confidence: Number(clampNum(0.56 + (threshold - ctx.priorCompressionRatio) * 0.6, 0.55, 0.94).toFixed(2)),
          telemetryBadge: `ATR_r ${ctx.priorCompressionRatio.toFixed(2)} | eff4 ${(ctx.efficiency4 * 100).toFixed(0)}%`,
          reason: `Variance compression ${ctx.priorCompressionRatio.toFixed(2)} <= ${threshold} with ${(ctx.efficiency4 * 100).toFixed(0)}% 4t efficiency (${mode}).`,
        };
      }

      if (primitive === "spread_normalized_excursion") {
        if (Math.abs(ctx.spreadNormalizedExcursion) < threshold || ctx.spreadToAtr > secondary) return null;
        const side = resolveSideFromImpulse(Math.sign(ctx.spreadNormalizedExcursion), mode);
        if (!side) return null;
        return {
          strategyId: this.id,
          strategyName: this.name,
          symbol: ctx.symbol,
          side,
          slAtrMult,
          rewardToRisk: this.rewardToRisk,
          confidence: Number(clampNum(0.54 + (Math.abs(ctx.spreadNormalizedExcursion) - threshold) * 0.08, 0.54, 0.94).toFixed(2)),
          telemetryBadge: `Z_sprd ${ctx.spreadNormalizedExcursion.toFixed(2)} | s/ATR ${ctx.spreadToAtr.toFixed(2)}`,
          reason: `Spread-normalized excursion Z=${ctx.spreadNormalizedExcursion.toFixed(2)} crossed ${threshold} (${mode}).`,
        };
      }

      if (primitive === "post_shock_stabilization") {
        const maxWindow = Math.max(1, Math.round(threshold));
        if (ctx.ticksSinceShock === null || ctx.ticksSinceShock < 1 || ctx.ticksSinceShock > maxWindow) return null;
        if (ctx.spreadRatio > secondary || ctx.shockDirection === 0) return null;
        const side = resolveSideFromImpulse(ctx.shockDirection, mode);
        if (!side) return null;
        return {
          strategyId: this.id,
          strategyName: this.name,
          symbol: ctx.symbol,
          side,
          slAtrMult,
          rewardToRisk: this.rewardToRisk,
          confidence: Number(clampNum(0.58 + (secondary - ctx.spreadRatio) * 0.25, 0.55, 0.94).toFixed(2)),
          telemetryBadge: `t+${ctx.ticksSinceShock}/${maxWindow} | sprd ${ctx.spreadRatio.toFixed(2)}x`,
          reason: `Post-shock window t+${ctx.ticksSinceShock} stabilized at spread ${ctx.spreadRatio.toFixed(2)}x (${mode}).`,
        };
      }

      // bipower_kurtosis_surge
      if (ctx.bipowerKurtosisRatio < threshold || ctx.spreadRatio > secondary) return null;
      const kurtSign = Math.sign(ctx.impulse4 !== 0 ? ctx.impulse4 : ctx.lastStep);
      const side = resolveSideFromImpulse(kurtSign, mode);
      if (!side) return null;
      return {
        strategyId: this.id,
        strategyName: this.name,
        symbol: ctx.symbol,
        side,
        slAtrMult,
        rewardToRisk: this.rewardToRisk,
        confidence: Number(clampNum(0.55 + (ctx.bipowerKurtosisRatio - threshold) * 0.05, 0.55, 0.94).toFixed(2)),
        telemetryBadge: `kurt ${ctx.bipowerKurtosisRatio.toFixed(2)}x | sprd ${ctx.spreadRatio.toFixed(2)}x`,
        reason: `Bipower kurtosis ratio ${ctx.bipowerKurtosisRatio.toFixed(2)}x >= ${threshold} (${mode}).`,
      };
    },
  };
}

/* ------------------------------------------------------------------ */
/* Persistence & JSON Export/Import (mt5_custom_strategies_v1)        */
/* ------------------------------------------------------------------ */

export function loadCustomStrategySpecs(storage?: Pick<Storage, "getItem"> | null): CustomStrategySpec[] {
  const store = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!store) return [];
  try {
    const raw = store.getItem(CUSTOM_STRATEGIES_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
      .map((item, idx) => sanitizeCustomStrategySpec(item as Partial<CustomStrategySpec>, `custom-${idx + 1}`));
  } catch {
    return [];
  }
}

export function saveCustomStrategySpecs(
  specs: readonly CustomStrategySpec[],
  storage?: Pick<Storage, "setItem"> | null
): void {
  const store = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!store) return;
  try {
    store.setItem(CUSTOM_STRATEGIES_STORAGE_KEY, JSON.stringify(specs));
  } catch {
    // Ignore storage quota failures
  }
}

export function exportCustomStrategiesJson(specs: readonly CustomStrategySpec[]): string {
  return JSON.stringify(
    {
      schema: "mt5_custom_strategies_v1",
      exportedAt: new Date().toISOString(),
      strategies: specs,
    },
    null,
    2
  );
}

export function importCustomStrategiesJson(jsonText: string): {
  ok: boolean;
  specs: CustomStrategySpec[];
  error?: string;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, specs: [], error: "Invalid JSON syntax." };
  }
  let list: unknown[] = [];
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (typeof parsed === "object" && parsed !== null) {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.strategies)) {
      list = obj.strategies;
    } else if (typeof obj.primitive === "string" || typeof obj.name === "string") {
      list = [obj];
    }
  }
  if (list.length === 0) {
    return { ok: false, specs: [], error: "No strategy definitions found in JSON payload." };
  }
  const specs = list
    .filter((entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null)
    .map((entry, idx) =>
      sanitizeCustomStrategySpec(entry as Partial<CustomStrategySpec>, `imp-${Date.now().toString(36)}-${idx}`)
    );
  return { ok: true, specs };
}
