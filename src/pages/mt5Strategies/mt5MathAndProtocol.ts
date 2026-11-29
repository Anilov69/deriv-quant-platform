/**
 * Page 10 — Microstructure Feature Engine, Validated ATR Bracket Geometry,
 * and Exact mt5_bridge.py WebSocket Wire-Protocol Serializers & Parsers.
 *
 * Zero hardcoded URLs, IPs, or tokens. Pure deterministic TypeScript.
 */

export type Mt5SymbolFamily = "jump" | "vol1s";
export type Mt5OrderSide = "buy" | "sell";

export interface Mt5SymbolMeta {
  symbol: string;
  shortLabel: string;
  family: Mt5SymbolFamily;
  defaultDigits: number;
  nominalAnnualVol: number;
}

export const MT5_UNIVERSE: readonly Mt5SymbolMeta[] = [
  { symbol: "Jump 10 Index", shortLabel: "JD 10", family: "jump", defaultDigits: 2, nominalAnnualVol: 0.1 },
  { symbol: "Jump 25 Index", shortLabel: "JD 25", family: "jump", defaultDigits: 2, nominalAnnualVol: 0.25 },
  { symbol: "Jump 50 Index", shortLabel: "JD 50", family: "jump", defaultDigits: 2, nominalAnnualVol: 0.5 },
  { symbol: "Jump 75 Index", shortLabel: "JD 75", family: "jump", defaultDigits: 2, nominalAnnualVol: 0.75 },
  { symbol: "Jump 100 Index", shortLabel: "JD 100", family: "jump", defaultDigits: 2, nominalAnnualVol: 1.0 },
  { symbol: "Volatility 10 (1s) Index", shortLabel: "V10 (1s)", family: "vol1s", defaultDigits: 2, nominalAnnualVol: 0.1 },
  { symbol: "Volatility 25 (1s) Index", shortLabel: "V25 (1s)", family: "vol1s", defaultDigits: 2, nominalAnnualVol: 0.25 },
  { symbol: "Volatility 50 (1s) Index", shortLabel: "V50 (1s)", family: "vol1s", defaultDigits: 2, nominalAnnualVol: 0.5 },
  { symbol: "Volatility 75 (1s) Index", shortLabel: "V75 (1s)", family: "vol1s", defaultDigits: 2, nominalAnnualVol: 0.75 },
  { symbol: "Volatility 100 (1s) Index", shortLabel: "V100 (1s)", family: "vol1s", defaultDigits: 2, nominalAnnualVol: 1.0 },
] as const;

export const MT5_SYMBOLS: readonly string[] = MT5_UNIVERSE.map((item) => item.symbol);

export const MT5_TICK_BUFFER_MAX = 160;
export const MT5_MIN_WARM_TICKS = 22;
export const MT5_DEFAULT_RISK_USD = 0.5;
export const MT5_DEFAULT_MAX_POSITIONS = 1;
export const MT5_DEFAULT_GLOBAL_COOLDOWN_MS = 3000;
export const MT5_DEFAULT_SESSION_SL = 3.5;
export const MT5_DEFAULT_SESSION_TP = 6.0;

export interface Mt5TickSample {
  symbol: string;
  bid: number;
  ask: number;
  mid: number;
  spread: number;
  digits: number;
  timestampMs: number;
}

export interface MarketTickContext {
  symbol: string;
  family: Mt5SymbolFamily;
  digits: number;
  samples: number;
  ready: boolean;
  bid: number;
  ask: number;
  mid: number;
  spread: number;
  atr15: number;
  atr100: number;
  atrRatio: number;
  priorAtr15: number;
  priorCompressionRatio: number;
  medianStep: number;
  medianSpread: number;
  spreadRatio: number;
  spreadToAtr: number;
  sigmaBpv: number;
  realizedSigma20: number;
  bipowerKurtosisRatio: number;
  diffusiveAtr15: number;
  diffusiveAtr100: number;
  diffusiveAtrRatio: number;
  diffusiveEfficiency20: number;
  diffusiveNet20: number;
  hurstProxy: number;
  lastStep: number;
  shockMultiple: number;
  ticksSinceShock: number | null;
  shockDirection: -1 | 0 | 1;
  shockExtremeMid: number | null;
  recoilRatio: number;
  impulse4: number;
  impulse4VsPriorAtr: number;
  efficiency4: number;
  spreadNormalizedExcursion: number;
  timestampMs: number;
}

export function mt5SymbolMeta(symbol: string): Mt5SymbolMeta {
  const found = MT5_UNIVERSE.find((item) => item.symbol === symbol);
  if (found) return found;
  const isJump = /jump/i.test(symbol);
  return {
    symbol,
    shortLabel: symbol.replace(/\s*Index$/i, ""),
    family: isJump ? "jump" : "vol1s",
    defaultDigits: 2,
    nominalAnnualVol: 0.5,
  };
}

export function clampNum(val: number, lo: number, hi: number): number {
  if (!Number.isFinite(val)) return lo;
  return Math.min(hi, Math.max(lo, val));
}

export function roundToDigits(value: number, digits: number): number {
  const safeDigits = clampNum(Math.trunc(digits), 0, 6);
  const factor = 10 ** safeDigits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function ceilToDigits(value: number, digits: number): number {
  const safeDigits = clampNum(Math.trunc(digits), 0, 6);
  const factor = 10 ** safeDigits;
  return Math.ceil(value * factor - 1e-9) / factor;
}

function floorToDigits(value: number, digits: number): number {
  const safeDigits = clampNum(Math.trunc(digits), 0, 6);
  const factor = 10 ** safeDigits;
  return Math.floor(value * factor + 1e-9) / factor;
}

export function inferDecimalDigits(bid: number, ask: number, fallback = 2): number {
  const countDec = (n: number): number => {
    if (!Number.isFinite(n)) return fallback;
    const s = String(n);
    const dot = s.indexOf(".");
    return dot < 0 ? 0 : Math.min(5, s.length - dot - 1);
  };
  return Math.max(fallback, countDec(bid), countDec(ask));
}

function mean(arr: readonly number[]): number {
  if (arr.length === 0) return 0;
  let sum = 0;
  for (const v of arr) sum += v;
  return sum / arr.length;
}

function median(arr: readonly number[]): number {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? 0.5 * (sorted[mid - 1] + sorted[mid]) : sorted[mid];
}

function hurstVarianceRatio(values: readonly number[], lag = 4): number {
  if (values.length < lag + 8) return 0.5;
  let sumSq1 = 0;
  const n1 = values.length - 1;
  for (let i = 1; i < values.length; i += 1) {
    const d1 = values[i] - values[i - 1];
    sumSq1 += d1 * d1;
  }
  const m1 = sumSq1 / n1;
  if (!Number.isFinite(m1) || m1 <= 1e-12) return 0.5;

  let sumSqK = 0;
  const nk = values.length - lag;
  for (let i = lag; i < values.length; i += 1) {
    const dk = values[i] - values[i - lag];
    sumSqK += dk * dk;
  }
  const mk = sumSqK / ( nk * lag );
  if (!Number.isFinite(mk) || mk <= 1e-12) return 0.15;

  const vr = mk / m1;
  return clampNum(0.5 * (1 + Math.log(vr) / Math.log(lag)), 0.1, 0.95);
}

/**
 * Computes institutional microstructure telemetry from rolling bid/ask ticks:
 * - Barndorff-Nielsen & Shephard Bipower Variation (sigmaBpv) & Jump-Kurtosis Ratio
 * - Jump-Scrubbed Synthetic Diffusive Path (diffusiveAtr15/100, diffusiveEfficiency20, hurstProxy)
 * - Shock Detection (ticksSinceShock, shockDirection, recoilRatio) & Spread Normalization
 * - 4-Tick Variance-Compression Ignition Impulse (priorCompressionRatio, impulse4VsPriorAtr, efficiency4)
 */
export function computeMarketTickContext(history: readonly Mt5TickSample[], symbolOverride?: string): MarketTickContext | null {
  if (history.length === 0) return null;
  const clean = history.filter((t) => Number.isFinite(t.bid) && Number.isFinite(t.ask) && t.bid > 0 && t.ask >= t.bid).slice(-MT5_TICK_BUFFER_MAX);
  const n = clean.length;
  if (n === 0) return null;

  const latest = clean[n - 1];
  const symbol = symbolOverride ?? latest.symbol;
  const meta = mt5SymbolMeta(symbol);
  const mids = clean.map((t) => t.mid);
  const spreads = clean.map((t) => Math.max(0, t.spread));

  const signedSteps: number[] = [];
  const absSteps: number[] = [];
  for (let i = 1; i < n; i += 1) {
    const step = mids[i] - mids[i - 1];
    signedSteps.push(step);
    absSteps.push(Math.abs(step));
  }

  const minUnit = 10 ** -latest.digits;
  const atr15 = Math.max(minUnit, mean(absSteps.slice(-15)));
  const atr100 = Math.max(minUnit, mean(absSteps.slice(-100)));
  const atrRatio = atr15 / Math.max(1e-9, atr100);

  const priorSteps = absSteps.slice(0, Math.max(0, absSteps.length - 4));
  const priorAtr15 = Math.max(minUnit, mean(priorSteps.slice(-15)) || atr15);
  const priorCompressionRatio = priorAtr15 / Math.max(1e-9, atr100);

  const medianStep = Math.max(minUnit, median(absSteps.slice(-100)));
  const medianSpread = Math.max(minUnit, median(spreads.slice(-60)));
  const spreadRatio = latest.spread / Math.max(1e-9, medianSpread);
  const spreadToAtr = latest.spread / Math.max(1e-9, atr15);

  // Realized Bipower Variation (jump-immune diffusive volatility) vs raw 20-tick RMS
  const winsorCap = medianStep * 5.0;
  const cleanAbs = absSteps.map((a) => (a > winsorCap ? medianStep * 1.4826 : a));
  const bpvSlice = cleanAbs.slice(-30);
  let bpvSum = 0;
  for (let i = 1; i < bpvSlice.length; i += 1) {
    bpvSum += bpvSlice[i] * bpvSlice[i - 1];
  }
  const bpvVar = bpvSlice.length >= 2 ? (Math.PI / (2 * (bpvSlice.length - 1))) * bpvSum : atr15 * atr15;
  const sigmaBpv = Math.max(minUnit, Math.sqrt(Math.max(0, bpvVar)));

  const tail20 = signedSteps.slice(-20);
  const rawVar20 = tail20.length > 0 ? tail20.reduce((s, d) => s + d * d, 0) / tail20.length : bpvVar;
  const realizedSigma20 = Math.sqrt(Math.max(0, rawVar20));
  const bipowerKurtosisRatio = rawVar20 / Math.max(1e-12, sigmaBpv * sigmaBpv);

  // Reconstruct jump-scrubbed synthetic diffusive path
  const cleanMids: number[] = [mids[0]];
  const diffusiveAbs: number[] = [];
  for (let i = 0; i < signedSteps.length; i += 1) {
    const d = signedSteps[i];
    const scrubbed = Math.abs(d) > winsorCap ? 0 : d;
    cleanMids.push(cleanMids[cleanMids.length - 1] + scrubbed);
    diffusiveAbs.push(Math.abs(scrubbed));
  }
  const diffusiveAtr15 = Math.max(minUnit, mean(diffusiveAbs.slice(-15)));
  const diffusiveAtr100 = Math.max(minUnit, mean(diffusiveAbs.slice(-100)));
  const diffusiveAtrRatio = diffusiveAtr15 / Math.max(1e-9, diffusiveAtr100);

  let diffusiveEfficiency20 = 0;
  let diffusiveNet20 = 0;
  if (cleanMids.length > 20) {
    diffusiveNet20 = cleanMids[cleanMids.length - 1] - cleanMids[cleanMids.length - 21];
    const path20 = diffusiveAbs.slice(-20).reduce((s, v) => s + v, 0);
    diffusiveEfficiency20 = path20 > 1e-9 ? clampNum(Math.abs(diffusiveNet20) / path20, 0, 1) : 0;
  }
  const hurstProxy = hurstVarianceRatio(cleanMids.slice(-29), 4);

  // Shock detection on Jump (or extreme tail) steps: |step| >= 11 * medianStep
  const shockGate = Math.max(medianStep * 11, diffusiveAtr100 * 7.5);
  let shockIdx = -1;
  let shockDirection: -1 | 0 | 1 = 0;
  let shockSize = 0;
  for (let i = 0; i < signedSteps.length; i += 1) {
    if (Math.abs(signedSteps[i]) >= shockGate) {
      shockIdx = i;
      shockDirection = signedSteps[i] > 0 ? 1 : -1;
      shockSize = Math.abs(signedSteps[i]);
    }
  }

  const ticksSinceShock = shockIdx >= 0 ? signedSteps.length - 1 - shockIdx : null;
  let shockExtremeMid: number | null = null;
  let recoilRatio = 0;
  if (shockIdx >= 0 && shockSize > 1e-9) {
    const postMids = mids.slice(shockIdx + 1);
    if (postMids.length > 0) {
      shockExtremeMid = shockDirection > 0 ? Math.max(...postMids) : Math.min(...postMids);
      const recoilDist = shockDirection > 0 ? shockExtremeMid - latest.mid : latest.mid - shockExtremeMid;
      recoilRatio = clampNum(recoilDist / shockSize, -1, 1);
    }
  }

  const lastStep = signedSteps.length > 0 ? signedSteps[signedSteps.length - 1] : 0;
  const shockMultiple = Math.abs(lastStep) / Math.max(1e-9, medianStep);

  let impulse4 = 0;
  let efficiency4 = 0;
  if (mids.length >= 5) {
    impulse4 = mids[mids.length - 1] - mids[mids.length - 5];
    const path4 = absSteps.slice(-4).reduce((s, v) => s + v, 0);
    efficiency4 = path4 > 1e-9 ? clampNum(Math.abs(impulse4) / path4, 0, 1) : 0;
  }
  const impulse4VsPriorAtr = Math.abs(impulse4) / Math.max(1e-9, priorAtr15);

  const recentMids20 = cleanMids.slice(-20);
  const meanMid20 = mean(recentMids20);
  const normDenom = Math.max(latest.spread, sigmaBpv * Math.sqrt(10), minUnit);
  const spreadNormalizedExcursion = (cleanMids[cleanMids.length - 1] - meanMid20) / normDenom;

  return {
    symbol,
    family: meta.family,
    digits: latest.digits,
    samples: n,
    ready: n >= MT5_MIN_WARM_TICKS,
    bid: latest.bid,
    ask: latest.ask,
    mid: latest.mid,
    spread: latest.spread,
    atr15,
    atr100,
    atrRatio,
    priorAtr15,
    priorCompressionRatio,
    medianStep,
    medianSpread,
    spreadRatio,
    spreadToAtr,
    sigmaBpv,
    realizedSigma20,
    bipowerKurtosisRatio,
    diffusiveAtr15,
    diffusiveAtr100,
    diffusiveAtrRatio,
    diffusiveEfficiency20,
    diffusiveNet20,
    hurstProxy,
    lastStep,
    shockMultiple,
    ticksSinceShock,
    shockDirection,
    shockExtremeMid,
    recoilRatio,
    impulse4,
    impulse4VsPriorAtr,
    efficiency4,
    spreadNormalizedExcursion,
    timestampMs: latest.timestampMs,
  };
}

/* ------------------------------------------------------------------ */
/* Exact mt5_bridge.py Order Bracket Builder & Protocol Serializers   */
/* ------------------------------------------------------------------ */

export interface Mt5MarketOrderPayload {
  action: "market_order";
  symbol: string;
  side: Mt5OrderSide;
  risk_usd: number;
  stop_loss: number;
  take_profit: number;
}

export interface BracketInput {
  symbol: string;
  side: Mt5OrderSide;
  bid: number;
  ask: number;
  atr15: number;
  spread: number;
  digits: number;
  riskUsd: number;
  slAtrMult: number;
  rewardToRisk: number;
}

/**
 * Enforces mt5_bridge.py server validation & transit-slippage buffer:
 * - Minimum distance >= Math.max(atr15 * 1.5, spread * 4) from live ask (for buy) or live bid (for sell)
 * - Never sends take_profit <= ask on "buy" or take_profit >= bid on "sell"
 * - Rounds stop_loss, take_profit, and risk_usd cleanly
 */
export function buildValidatedMarketOrder(input: BracketInput): Mt5MarketOrderPayload | null {
  if (!Number.isFinite(input.bid) || !Number.isFinite(input.ask) || input.bid <= 0 || input.ask < input.bid) {
    return null;
  }
  const digits = clampNum(Math.trunc(input.digits), 0, 6);
  const point = 10 ** -digits;
  const safeSpread = Math.max(0, input.ask - input.bid, input.spread);
  const safeAtr = Math.max(point * 5, input.atr15);

  const rawFloor = Math.max(safeAtr * 1.5, safeSpread * 4, point * 10);
  const slDist = Math.max(rawFloor, safeAtr * Math.max(0.5, input.slAtrMult));
  const rr = clampNum(input.rewardToRisk, 0.8, 10);
  const tpDist = Math.max(rawFloor, slDist * rr);
  const safeRisk = Number(clampNum(input.riskUsd, 0.1, 50).toFixed(2));

  if (input.side === "buy") {
    // Anchor BUY TP >= ceil(ask + tpDist) and SL <= floor(bid - slDist) so decimal rounding never shrinks the transit guard
    const stopLoss = floorToDigits(input.bid - slDist, digits);
    const takeProfit = ceilToDigits(Math.max(input.ask + point * 2, input.ask + tpDist), digits);
    if (takeProfit <= input.ask || stopLoss >= input.bid || stopLoss <= 0) return null;
    return {
      action: "market_order",
      symbol: input.symbol,
      side: "buy",
      risk_usd: safeRisk,
      stop_loss: stopLoss,
      take_profit: takeProfit,
    };
  }

  // Anchor SELL TP <= floor(bid - tpDist) and SL >= ceil(ask + slDist) so decimal rounding never shrinks the transit guard
  const stopLoss = ceilToDigits(input.ask + slDist, digits);
  const takeProfit = floorToDigits(Math.min(input.bid - point * 2, input.bid - tpDist), digits);
  if (takeProfit >= input.bid || stopLoss <= input.ask || takeProfit <= 0) return null;
  return {
    action: "market_order",
    symbol: input.symbol,
    side: "sell",
    risk_usd: safeRisk,
    stop_loss: stopLoss,
    take_profit: takeProfit,
  };
}

export function serializeAuthCommand(token: string): string {
  return JSON.stringify({ action: "auth", token: token.trim() });
}

export function serializeSubscribeCommand(symbols: readonly string[] = MT5_SYMBOLS, interval = 0.5): string {
  return JSON.stringify({ action: "subscribe", symbols: [...symbols], interval });
}

export function serializeTelemetryCommand(symbols: readonly string[] = MT5_SYMBOLS): string {
  return JSON.stringify({ action: "telemetry", symbols: [...symbols] });
}

export function serializeAccountCommand(): string {
  return JSON.stringify({ action: "account" });
}

export function serializeCloseAllCommand(): string {
  return JSON.stringify({ action: "close_all" });
}

export function validateBridgeWsUrl(rawUrl: string): { valid: boolean; normalized: string; error?: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { valid: false, normalized: "", error: "Enter your Bridge WSS URL." };
  let candidate = trimmed;
  if (/^https:\/\//i.test(candidate)) candidate = "wss://" + candidate.slice(8);
  else if (/^http:\/\//i.test(candidate)) candidate = "ws://" + candidate.slice(7);
  if (!/^wss?:\/\/[^\s/]+/i.test(candidate)) {
    return { valid: false, normalized: candidate, error: "URL must start with wss:// (or ws:// for local LAN)." };
  }
  return { valid: true, normalized: candidate };
}

/* ------------------------------------------------------------------ */
/* Defensive mt5_bridge.py Incoming Frame Parser                      */
/* ------------------------------------------------------------------ */

export interface Mt5AccountSnapshot {
  balance: number;
  equity: number;
  floatingPnl: number;
  freeMargin: number;
  margin: number;
  currency: string;
  login?: string;
  server?: string;
}

export interface Mt5OpenPosition {
  ticket: string;
  symbol: string;
  side: Mt5OrderSide;
  volume: number;
  openPrice: number;
  currentPrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
  profit: number;
  openedAt: string;
}

export interface Mt5OrderAck {
  ok: boolean;
  ticket?: string;
  symbol?: string;
  side?: Mt5OrderSide;
  price?: number;
  volume?: number;
  message: string;
}

export interface ParsedBridgePacket {
  isError: boolean;
  errorMessage?: string;
  authConfirmed: boolean;
  account?: Mt5AccountSnapshot;
  ticks: Mt5TickSample[];
  positions?: Mt5OpenPosition[];
  orderAck?: Mt5OrderAck;
  closeAllAck?: string;
}

function asObj(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function asNum(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const p = Number(v);
    if (Number.isFinite(p)) return p;
  }
  return null;
}

function parseSingleQuoteObj(item: Record<string, unknown>, fallbackSymbol?: string, now = Date.now()): Mt5TickSample | null {
  const symbol = String(item.symbol ?? item.name ?? fallbackSymbol ?? "").trim();
  if (!symbol) return null;
  const bid = asNum(item.bid ?? item.Bid);
  const ask = asNum(item.ask ?? item.Ask);
  if (bid === null || ask === null || bid <= 0 || ask <= 0) return null;
  const safeAsk = Math.max(bid, ask);
  const explicitDigits = asNum(item.digits ?? item.Digits);
  const meta = mt5SymbolMeta(symbol);
  const digits =
    explicitDigits !== null && explicitDigits >= 0
      ? Math.trunc(explicitDigits)
      : inferDecimalDigits(bid, safeAsk, meta.defaultDigits);
  const rawTs = asNum(item.time_msc ?? item.timestamp_ms ?? item.time ?? item.ts);
  const timestampMs =
    rawTs !== null && rawTs > 0 ? (rawTs < 1e11 ? Math.round(rawTs * 1000) : Math.round(rawTs)) : now;
  return {
    symbol,
    bid,
    ask: safeAsk,
    mid: 0.5 * (bid + safeAsk),
    spread: Math.max(0, safeAsk - bid),
    digits,
    timestampMs,
  };
}

function parsePositionObj(item: Record<string, unknown>): Mt5OpenPosition | null {
  const ticket = String(item.ticket ?? item.id ?? item.order ?? item.position_id ?? "").trim();
  const symbol = String(item.symbol ?? "").trim();
  if (!ticket && !symbol) return null;
  const rawType = item.side ?? item.type ?? item.direction;
  let side: Mt5OrderSide = "buy";
  if (rawType === 1 || rawType === "1" || String(rawType).toLowerCase().includes("sell") || String(rawType).toLowerCase() === "short") {
    side = "sell";
  }
  const volume = asNum(item.volume ?? item.lots ?? item.lot) ?? 0;
  const openPrice = asNum(item.price_open ?? item.open_price ?? item.entry_price ?? item.price) ?? 0;
  const currentPrice = asNum(item.price_current ?? item.current_price ?? item.mark_price) ?? openPrice;
  const sl = asNum(item.sl ?? item.stop_loss);
  const tp = asNum(item.tp ?? item.take_profit);
  const profit = asNum(item.profit ?? item.pnl ?? item.floating_pnl ?? item.unrealized_pnl) ?? 0;
  const rawTime = item.time ?? item.open_time ?? item.opened_at;
  let openedAt = "";
  if (typeof rawTime === "number" && rawTime > 0) {
    openedAt = new Date(rawTime < 1e11 ? rawTime * 1000 : rawTime).toISOString();
  } else if (typeof rawTime === "string") {
    openedAt = rawTime;
  }
  return {
    ticket: ticket || symbol + "-" + side,
    symbol: symbol || "MT5",
    side,
    volume,
    openPrice,
    currentPrice,
    stopLoss: sl !== null && sl > 0 ? sl : null,
    takeProfit: tp !== null && tp > 0 ? tp : null,
    profit,
    openedAt,
  };
}

/**
 * Parses incoming mt5_bridge.py JSON frames whether fields are top-level or nested
 * under data / account / quotes / ticks / positions.
 */
export function parseBridgeMessage(raw: string, now = Date.now()): ParsedBridgePacket | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const root = asObj(parsed);
  if (!root) return null;
  const data = asObj(root.data) ?? root;

  const msgType = String(root.type ?? root.event ?? root.action ?? data.type ?? "").toLowerCase();
  const status = String(root.status ?? data.status ?? "").toLowerCase();

  if (
    msgType === "error" ||
    status === "error" ||
    status === "unauthorized" ||
    root.ok === false ||
    (typeof root.error === "string" && root.error.length > 0 && msgType !== "order_result")
  ) {
    const errText = String(root.message ?? root.error ?? root.detail ?? data.message ?? data.error ?? "Bridge error");
    return {
      isError: true,
      errorMessage: errText,
      authConfirmed: false,
      ticks: [],
    };
  }

  let authConfirmed =
    msgType === "auth" ||
    msgType === "auth_ok" ||
    msgType === "authenticated" ||
    msgType === "welcome" ||
    msgType === "subscribed" ||
    status === "authenticated" ||
    status === "ok" ||
    root.authenticated === true ||
    data.authenticated === true;

  // Parse Account Snapshot
  let account: Mt5AccountSnapshot | undefined;
  const acctSrc = asObj(root.account) ?? asObj(data.account) ?? asObj(data.account_info) ?? (asNum(data.balance) !== null ? data : null);
  if (acctSrc && asNum(acctSrc.balance) !== null) {
    const balance = asNum(acctSrc.balance) ?? 0;
    const equity = asNum(acctSrc.equity) ?? balance;
    const floatingPnl =
      asNum(acctSrc.profit ?? acctSrc.floating_pnl ?? acctSrc.unrealized_pnl) ?? Number((equity - balance).toFixed(2));
    const freeMargin = asNum(acctSrc.margin_free ?? acctSrc.free_margin ?? acctSrc.freeMargin) ?? equity;
    const margin = asNum(acctSrc.margin) ?? 0;
    account = {
      balance,
      equity,
      floatingPnl,
      freeMargin,
      margin,
      currency: String(acctSrc.currency ?? "USD"),
      login: acctSrc.login !== undefined ? String(acctSrc.login) : undefined,
      server: typeof acctSrc.server === "string" ? acctSrc.server : undefined,
    };
    authConfirmed = true;
  }

  // Parse Quotes / Ticks (supports array, symbol-keyed map, or single-tick frame)
  const ticks: Mt5TickSample[] = [];
  const quotesCandidate = root.quotes ?? root.ticks ?? data.quotes ?? data.ticks ?? root.symbols_data ?? data.symbols_data;
  if (Array.isArray(quotesCandidate)) {
    for (const entry of quotesCandidate) {
      const obj = asObj(entry);
      if (!obj) continue;
      const sample = parseSingleQuoteObj(obj, undefined, now);
      if (sample) ticks.push(sample);
    }
  } else if (asObj(quotesCandidate)) {
    for (const [symKey, val] of Object.entries(quotesCandidate as Record<string, unknown>)) {
      const obj = asObj(val);
      if (!obj) continue;
      const sample = parseSingleQuoteObj(obj, symKey, now);
      if (sample) ticks.push(sample);
    }
  } else {
    const singleTick = asObj(root.tick) ?? asObj(data.tick) ?? (asNum(data.bid) !== null ? data : null);
    if (singleTick) {
      const sample = parseSingleQuoteObj(singleTick, undefined, now);
      if (sample) ticks.push(sample);
    }
  }
  if (ticks.length > 0) authConfirmed = true;

  // Parse Open Positions
  let positions: Mt5OpenPosition[] | undefined;
  const posCandidate = root.positions ?? root.open_positions ?? data.positions ?? data.open_positions;
  if (Array.isArray(posCandidate)) {
    positions = posCandidate
      .map((item) => {
        const obj = asObj(item);
        return obj ? parsePositionObj(obj) : null;
      })
      .filter((p): p is Mt5OpenPosition => p !== null);
    authConfirmed = true;
  }

  // Parse Market Order Execution Result
  let orderAck: Mt5OrderAck | undefined;
  if (
    msgType === "market_order" ||
    msgType === "order_result" ||
    msgType === "order" ||
    msgType === "execution" ||
    root.order_result !== undefined ||
    data.ticket !== undefined ||
    data.retcode !== undefined
  ) {
    const ordSrc = asObj(root.order_result) ?? asObj(data.order_result) ?? data;
    const retcode = asNum(ordSrc.retcode);
    const ok =
      ordSrc.ok === true ||
      status === "filled" ||
      status === "executed" ||
      status === "ok" ||
      retcode === 10009 ||
      (ordSrc.ok !== false && ordSrc.error === undefined && (ordSrc.ticket !== undefined || ordSrc.order !== undefined));
    const sideRaw = String(ordSrc.side ?? ordSrc.type ?? "").toLowerCase();
    orderAck = {
      ok,
      ticket: ordSrc.ticket !== undefined ? String(ordSrc.ticket) : ordSrc.order !== undefined ? String(ordSrc.order) : undefined,
      symbol: typeof ordSrc.symbol === "string" ? ordSrc.symbol : undefined,
      side: sideRaw === "sell" ? "sell" : sideRaw === "buy" ? "buy" : undefined,
      price: asNum(ordSrc.price ?? ordSrc.fill_price) ?? undefined,
      volume: asNum(ordSrc.volume ?? ordSrc.lots) ?? undefined,
      message: String(ordSrc.message ?? ordSrc.comment ?? ordSrc.error ?? (ok ? "Order executed on MT5" : "Order rejected by MT5")),
    };
    authConfirmed = true;
  }

  // Parse Close-All Result
  let closeAllAck: string | undefined;
  if (msgType === "close_all" || msgType === "close_all_result" || root.closed_count !== undefined || data.closed_count !== undefined) {
    const count = asNum(root.closed_count ?? data.closed_count ?? data.closed);
    closeAllAck =
      typeof data.message === "string"
        ? data.message
        : count !== null
          ? "Emergency Close-All flattened " + count + " position(s)."
          : "Emergency Close-All acknowledged by MT5 bridge.";
    authConfirmed = true;
  }

  return {
    isError: false,
    authConfirmed,
    account,
    ticks,
    positions,
    orderAck,
    closeAllAck,
  };
}
