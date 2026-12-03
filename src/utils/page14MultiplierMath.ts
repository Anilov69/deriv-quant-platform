import type { Tick } from "@/deriv";

export const PAGE14_SYMBOLS = ["R_10", "R_25", "R_50", "R_75", "R_100"] as const;
export type Page14Symbol = (typeof PAGE14_SYMBOLS)[number];
export type MultiplierDirection = "MULTUP" | "MULTDOWN";

export const PAGE14_MULTIPLIER_BY_SYMBOL: Record<Page14Symbol, number> = {
  R_10: 150,
  R_25: 100,
  R_50: 75,
  R_75: 50,
  R_100: 30,
};

export interface Page14Config {
  riskPerTrade: number;
  slopeThreshold: number;
  atrBandLow: number;
  atrBandHigh: number;
  emaFast: number;
  emaSlow: number;
  stopAtr: number;
  takeProfitAtr: number;
  timeStopTicks: number;
  dailyLossLimitPct: number;
  dailyProfitLockPct: number;
  maxConsecutiveLosses: number;
  equityFloorPct: number;
  commissionRate: number;
}

export const PAGE14_DEFAULTS: Page14Config = {
  riskPerTrade: 0.015,
  slopeThreshold: 0.6,
  atrBandLow: 0.7,
  atrBandHigh: 1.8,
  emaFast: 20,
  emaSlow: 60,
  stopAtr: 1.0,
  takeProfitAtr: 1.6,
  timeStopTicks: 60,
  dailyLossLimitPct: 0.06,
  dailyProfitLockPct: 0.08,
  maxConsecutiveLosses: 5,
  equityFloorPct: 0.6,
  commissionRate: 0.01,
};

export interface Page14Signal {
  symbol: Page14Symbol;
  samples: number;
  spot: number;
  emaFast: number;
  emaSlow: number;
  atr: number;
  atrMedian: number;
  atrRatio: number;
  slope: number;
  direction: MultiplierDirection | null;
  reason: string;
}

export interface Page14RiskState {
  sessionStartEquity: number;
  dayStartEquity: number;
  currentEquity: number;
  consecutiveLosses: number;
  killed: boolean;
}

export interface RiskApproval {
  approved: boolean;
  reason: string;
  stake: number;
  maxLoss: number;
  dailyPnlPct: number;
  sessionDrawdownPct: number;
}

export interface MultiplierExitAmounts {
  stopLoss: number;
  takeProfit: number;
  stopDistance: number;
  takeProfitDistance: number;
}

export interface BacktestTrade {
  entryIndex: number;
  exitIndex: number;
  direction: MultiplierDirection;
  entryPrice: number;
  exitPrice: number;
  pnl: number;
  result: "stop" | "target" | "time";
}

export interface Page14BacktestReport {
  sampleCount: number;
  outOfSampleTrades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  netPnl: number;
  expectancy: number;
  profitFactor: number | null;
  maxDrawdownPct: number;
  longestLosingStreak: number;
  riskOfRuinPct: number | null;
  goNoGo: boolean;
  reasons: string[];
  trades: BacktestTrade[];
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

function ema(values: readonly number[], period: number): number {
  if (values.length === 0) return 0;
  const alpha = 2 / (Math.max(1, period) + 1);
  let current = values[0];
  for (let index = 1; index < values.length; index += 1) current += alpha * (values[index] - current);
  return current;
}

function average(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function roundMoney(value: number): number {
  return Number.isFinite(value) ? Math.round((value + Number.EPSILON) * 100) / 100 : 0;
}

export function multiplierForSymbol(symbol: string): number {
  return PAGE14_MULTIPLIER_BY_SYMBOL[symbol as Page14Symbol] ?? PAGE14_MULTIPLIER_BY_SYMBOL.R_25;
}

export function computePage14Signal(
  symbol: Page14Symbol,
  ticks: readonly Tick[],
  config: Page14Config = PAGE14_DEFAULTS,
): Page14Signal {
  const quotes = ticks.map((tick) => tick.quote).filter((quote) => Number.isFinite(quote) && quote > 0).slice(-200);
  const spot = quotes[quotes.length - 1] ?? 0;
  const changes = quotes.slice(1).map((quote, index) => Math.abs(quote - quotes[index]));
  const atrWindow = 14;
  const atr = average(changes.slice(-atrWindow));
  const rollingAtrs: number[] = [];
  for (let end = atrWindow; end <= changes.length; end += 1) {
    rollingAtrs.push(average(changes.slice(end - atrWindow, end)));
  }
  const atrMedian = median(rollingAtrs.slice(-60));
  const atrRatio = atrMedian > 0 ? atr / atrMedian : 0;
  const emaFast = ema(quotes, config.emaFast);
  const emaSlow = ema(quotes, config.emaSlow);
  const slope = atr > 0 ? (emaFast - emaSlow) / atr : 0;
  const ready = quotes.length >= Math.max(config.emaSlow + 1, 61) && atr > 0 && atrMedian > 0;
  const volatilityValid = atrRatio >= config.atrBandLow && atrRatio <= config.atrBandHigh;
  const directional = Math.abs(slope) >= config.slopeThreshold;
  let direction: MultiplierDirection | null = null;
  let reason = "Warming up indicator window.";
  if (ready && !volatilityValid) reason = "ATR regime outside configured band.";
  else if (ready && !directional) reason = "EMA slope below entry threshold.";
  else if (ready && volatilityValid && directional) {
    direction = slope > 0 ? "MULTUP" : "MULTDOWN";
    reason = "EMA trend and normalized slope confirm the ATR regime.";
  }
  return { symbol, samples: quotes.length, spot, emaFast, emaSlow, atr, atrMedian, atrRatio, slope, direction, reason };
}

/** Converts ATR price distances to account-currency limit_order amounts for a multiplier quote. */
export function multiplierExitAmounts(input: {
  spot: number;
  atr: number;
  stake: number;
  multiplier: number;
  stopAtr?: number;
  takeProfitAtr?: number;
}): MultiplierExitAmounts {
  const spot = Math.max(1e-12, input.spot);
  const stake = Math.max(0, input.stake);
  const multiplier = Math.max(1, input.multiplier);
  const stopDistance = Math.max(0, input.atr) * (input.stopAtr ?? PAGE14_DEFAULTS.stopAtr);
  const takeProfitDistance = Math.max(0, input.atr) * (input.takeProfitAtr ?? PAGE14_DEFAULTS.takeProfitAtr);
  const stopLoss = Math.min(stake, Math.max(0.01, roundMoney(stake * multiplier * stopDistance / spot)));
  const takeProfit = Math.max(0.01, roundMoney(stake * multiplier * takeProfitDistance / spot));
  return { stopLoss, takeProfit, stopDistance, takeProfitDistance };
}

export function approvePage14Risk(input: {
  equity: number;
  minimumStake: number;
  state: Page14RiskState;
  config?: Page14Config;
}): RiskApproval {
  const config = input.config ?? PAGE14_DEFAULTS;
  const equity = Math.max(0, input.equity);
  const dayStart = Math.max(0, input.state.dayStartEquity);
  const sessionStart = Math.max(0, input.state.sessionStartEquity);
  const dailyPnlPct = dayStart > 0 ? (equity - dayStart) / dayStart : 0;
  const sessionDrawdownPct = sessionStart > 0 ? Math.max(0, (sessionStart - equity) / sessionStart) : 0;
  const stake = roundMoney(equity * config.riskPerTrade);
  const blocked = (reason: string): RiskApproval => ({ approved: false, reason, stake, maxLoss: stake, dailyPnlPct, sessionDrawdownPct });

  if (input.state.killed) return blocked("Kill switch is engaged.");
  if (equity <= 0 || dayStart <= 0 || sessionStart <= 0) return blocked("Live equity baseline is unavailable.");
  if (equity < sessionStart * config.equityFloorPct) return blocked("Equity fell below the session equity floor.");
  if (dailyPnlPct <= -config.dailyLossLimitPct) return blocked("Daily loss limit reached.");
  if (dailyPnlPct >= config.dailyProfitLockPct) return blocked("Daily profit lock reached.");
  if (input.state.consecutiveLosses >= config.maxConsecutiveLosses) return blocked("Consecutive-loss breaker reached.");
  if (input.minimumStake > stake + 1e-9) return blocked("Venue minimum exceeds the fixed-fractional risk budget.");
  return { approved: true, reason: "Risk gate approved a fixed-fractional stake.", stake, maxLoss: stake, dailyPnlPct, sessionDrawdownPct };
}

export function updatePage14RiskState(
  state: Page14RiskState,
  netRoundPnl: number,
): Page14RiskState {
  return { ...state, consecutiveLosses: netRoundPnl < 0 ? state.consecutiveLosses + 1 : 0 };
}

function maxDrawdownPercent(pnls: readonly number[]): number {
  let equity = 1;
  let peak = 1;
  let maxDrawdown = 0;
  for (const pnl of pnls) {
    equity += pnl;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, peak > 0 ? (peak - equity) / peak : 1);
  }
  return maxDrawdown * 100;
}

function seededRandom(seed: number): () => number {
  let value = seed >>> 0;
  return () => {
    value = (1664525 * value + 1013904223) >>> 0;
    return value / 0x1_0000_0000;
  };
}

function monteCarloRiskOfRuin(returns: readonly number[], config: Page14Config): number | null {
  if (returns.length < 20) return null;
  const random = seededRandom(0x14c0ffee);
  const simulations = 1000;
  const horizon = 250;
  let ruined = 0;
  for (let path = 0; path < simulations; path += 1) {
    let equity = 1;
    for (let trade = 0; trade < horizon; trade += 1) {
      const sample = returns[Math.floor(random() * returns.length)];
      equity *= 1 + config.riskPerTrade * sample;
      if (equity < config.equityFloorPct) {
        ruined += 1;
        break;
      }
    }
  }
  return (ruined / simulations) * 100;
}

/** Chronological 70/30 tick split; reports only trades whose signal originates in the final 30%. */
export function runPage14Backtest(input: {
  symbol: Page14Symbol;
  ticks: readonly Tick[];
  pipSize: number;
  multiplier?: number;
  config?: Page14Config;
}): Page14BacktestReport {
  const config = input.config ?? PAGE14_DEFAULTS;
  const ticks = input.ticks.filter((tick) => Number.isFinite(tick.quote) && tick.quote > 0);
  const startIndex = Math.floor(ticks.length * 0.7);
  const multiplier = input.multiplier ?? multiplierForSymbol(input.symbol);
  const stake = 1;
  const commission = stake * config.commissionRate;
  const trades: BacktestTrade[] = [];
  let cursor = Math.max(startIndex, config.emaSlow + 1);

  while (cursor < ticks.length - 2) {
    const history = ticks.slice(Math.max(0, cursor - 199), cursor + 1);
    const signal = computePage14Signal(input.symbol, history, config);
    if (!signal.direction) {
      cursor += 1;
      continue;
    }
    const entryIndex = cursor + 1;
    const slippage = Math.max(0, input.pipSize);
    const rawEntry = ticks[entryIndex].quote;
    const entryPrice = signal.direction === "MULTUP" ? rawEntry + slippage : rawEntry - slippage;
    const stopPriceDistance = signal.atr * config.stopAtr;
    const targetPriceDistance = signal.atr * config.takeProfitAtr;
    let exitIndex = Math.min(ticks.length - 1, entryIndex + Math.max(1, config.timeStopTicks));
    let result: BacktestTrade["result"] = "time";
    let rawExit = ticks[exitIndex].quote;

    for (let index = entryIndex + 1; index <= exitIndex; index += 1) {
      const price = ticks[index].quote;
      if (signal.direction === "MULTUP") {
        if (price <= entryPrice - stopPriceDistance) {
          exitIndex = index;
          rawExit = entryPrice - stopPriceDistance;
          result = "stop";
          break;
        }
        if (price >= entryPrice + targetPriceDistance) {
          exitIndex = index;
          rawExit = entryPrice + targetPriceDistance;
          result = "target";
          break;
        }
      } else {
        if (price >= entryPrice + stopPriceDistance) {
          exitIndex = index;
          rawExit = entryPrice + stopPriceDistance;
          result = "stop";
          break;
        }
        if (price <= entryPrice - targetPriceDistance) {
          exitIndex = index;
          rawExit = entryPrice - targetPriceDistance;
          result = "target";
          break;
        }
      }
    }

    const exitPrice = signal.direction === "MULTUP" ? rawExit - slippage : rawExit + slippage;
    const signedMove = signal.direction === "MULTUP" ? exitPrice - entryPrice : entryPrice - exitPrice;
    const grossPnl = stake * multiplier * signedMove / Math.max(1e-12, entryPrice);
    const pnl = Math.max(-stake, grossPnl - commission);
    trades.push({ entryIndex, exitIndex, direction: signal.direction, entryPrice, exitPrice, pnl, result });
    cursor = Math.max(cursor + 1, exitIndex + 1);
  }

  const wins = trades.filter((trade) => trade.pnl > 0).length;
  const losses = trades.filter((trade) => trade.pnl < 0).length;
  const netPnl = roundMoney(trades.reduce((sum, trade) => sum + trade.pnl, 0));
  const grossProfit = trades.reduce((sum, trade) => sum + Math.max(0, trade.pnl), 0);
  const grossLoss = trades.reduce((sum, trade) => sum + Math.abs(Math.min(0, trade.pnl)), 0);
  const returns = trades.map((trade) => trade.pnl / stake);
  const maxDrawdownPct = maxDrawdownPercent(returns.map((value) => value * config.riskPerTrade));
  let losingStreak = 0;
  let longestLosingStreak = 0;
  for (const trade of trades) {
    losingStreak = trade.pnl < 0 ? losingStreak + 1 : 0;
    longestLosingStreak = Math.max(longestLosingStreak, losingStreak);
  }
  const riskOfRuinPct = monteCarloRiskOfRuin(returns, config);
  const expectancy = trades.length > 0 ? trades.reduce((sum, trade) => sum + trade.pnl, 0) / trades.length : 0;
  const reasons: string[] = [];
  if (trades.length < 100) reasons.push("Out-of-sample sample is below 100 trades.");
  if (expectancy <= 0) reasons.push("Net expectancy is not positive after slippage and commission assumptions.");
  if (maxDrawdownPct >= (1 - config.equityFloorPct) * 100) reasons.push("Maximum drawdown exceeds the configured equity-floor budget.");
  if (riskOfRuinPct === null || riskOfRuinPct > 20) reasons.push("Monte Carlo risk-of-ruin exceeds the 20% gate or has too few observations.");
  return {
    sampleCount: ticks.length,
    outOfSampleTrades: trades.length,
    wins,
    losses,
    winRatePct: trades.length > 0 ? roundMoney((wins / trades.length) * 100) : 0,
    netPnl,
    expectancy: roundMoney(expectancy),
    profitFactor: grossLoss > 0 ? roundMoney(grossProfit / grossLoss) : grossProfit > 0 ? null : null,
    maxDrawdownPct: roundMoney(maxDrawdownPct),
    longestLosingStreak,
    riskOfRuinPct: riskOfRuinPct === null ? null : roundMoney(riskOfRuinPct),
    goNoGo: reasons.length === 0,
    reasons,
    trades,
  };
}
