import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactElement } from "react";
import type { Account, DerivSession, QuoteRequest, SymbolInfo, Tick } from "@/deriv";
import {
  PAGE14_DEFAULTS,
  PAGE14_MULTIPLIER_BY_SYMBOL,
  PAGE14_SYMBOLS,
  approvePage14Risk,
  computePage14Signal,
  multiplierExitAmounts,
  multiplierForSymbol,
  roundMoney,
  runPage14Backtest,
  updatePage14RiskState,
} from "@/utils/page14MultiplierMath";
import type {
  MultiplierDirection,
  Page14BacktestReport,
  Page14Config,
  Page14RiskState,
  Page14Signal,
  Page14Symbol,
} from "@/utils/page14MultiplierMath";

interface Props {
  sessionRef: { readonly current: DerivSession | null };
  connected: boolean;
  symbols: SymbolInfo[];
  accounts: Account[];
  accountId: string;
  accountKind: "demo" | "real" | "unknown";
  balance: number | null;
  currency: string;
  onConnect: () => void;
  onAccountChange: (accountId: string) => void;
  onNotice: (text: string, tone: "bad" | "ok") => void;
  bindContractListener: (handler: ((payload: unknown) => void) | null) => void;
  bindNavigationGuard: (handler: (() => string | null) | null) => void;
}

interface Position {
  contractId: number;
  watchId: string;
  symbol: Page14Symbol;
  direction: MultiplierDirection;
  multiplier: number;
  stake: number;
  stopLoss: number;
  takeProfit: number;
  entrySpot: number;
  openedAt: number;
  heldTicks: number;
  closing: boolean;
  accountKind: "demo" | "real" | "unknown";
  pnl: number;
  status: string;
}

interface TradeRow {
  timestamp: string;
  symbol: Page14Symbol;
  direction: MultiplierDirection;
  multiplier: number;
  stake: number;
  stopLoss: number;
  takeProfit: number;
  pnl: number;
  accountKind: string;
  contractId: number;
}

interface FeedView {
  symbol: Page14Symbol;
  signal: Page14Signal;
  minStakeUp: number;
  minStakeDown: number;
  error: string | null;
}

function page14AuditCsv(rows: readonly TradeRow[]): string {
  const escape = (value: string | number): string => {
    const text = String(value);
    const containsCsvSpecial = text.includes(",") || text.includes('"') || text.includes(String.fromCharCode(10)) || text.includes(String.fromCharCode(13));
    return containsCsvSpecial ? '"' + text.replace(/"/g, '""') + '"' : text;
  };
  const header = ["Timestamp", "Symbol", "Direction", "Multiplier", "Stake", "Stop Loss", "Take Profit", "Net P&L", "Account", "Contract ID"];
  return [header.join(","), ...rows.map((row) => [
    row.timestamp,
    row.symbol,
    row.direction,
    row.multiplier,
    row.stake.toFixed(2),
    row.stopLoss.toFixed(2),
    row.takeProfit.toFixed(2),
    row.pnl.toFixed(2),
    row.accountKind,
    row.contractId,
  ].map(escape).join(","))].join(String.fromCharCode(10));
}

const MAX_HISTORY = 500;
const BACKTEST_TICKS = 5000;
const DEMO_LIVE_GATE_TRADES = 1000;

function numberValue(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function mergeTicks(previous: readonly Tick[], next: readonly Tick[], max = MAX_HISTORY): Tick[] {
  const ticks = new Map<number, Tick>();
  for (const tick of previous) if (tick.quote > 0 && Number.isFinite(tick.quote)) ticks.set(tick.epoch, tick);
  for (const tick of next) if (tick.quote > 0 && Number.isFinite(tick.quote)) ticks.set(tick.epoch, tick);
  return [...ticks.values()].sort((a, b) => a.epoch - b.epoch).slice(-max);
}

function dayKey(timestamp = Date.now()): string {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function Metric({ label, value, tone = "normal" }: { label: string; value: string; tone?: "normal" | "green" | "red" | "amber" }): ReactElement {
  const color = tone === "green" ? "text-emerald-300" : tone === "red" ? "text-rose-300" : tone === "amber" ? "text-amber-300" : "text-slate-100";
  return (
    <div className="min-w-0 rounded-lg border border-slate-800 bg-slate-950/70 px-2.5 py-2">
      <div className="truncate text-[9px] text-slate-500">{label}</div>
      <div className={"mt-0.5 truncate font-mono text-xs font-semibold " + color}>{value}</div>
    </div>
  );
}

export default function Page14MultiplierRiskPage({
  sessionRef,
  connected,
  symbols,
  accounts,
  accountId,
  accountKind,
  balance,
  currency,
  onConnect,
  onAccountChange,
  onNotice,
  bindContractListener,
  bindNavigationGuard,
}: Props): ReactElement {
  const aliveRef = useRef(true);
  const connectedRef = useRef(connected);
  const accountKindRef = useRef(accountKind);
  const lastRiskAccountIdRef = useRef(accountId);
  const currencyRef = useRef(currency || "USD");
  const balanceRef = useRef<number | null>(balance);
  const configRef = useRef<Page14Config>(PAGE14_DEFAULTS);
  const multipliersRef = useRef<Record<Page14Symbol, number>>({ ...PAGE14_MULTIPLIER_BY_SYMBOL });
  const enabledSymbolsRef = useRef<Set<Page14Symbol>>(new Set(["R_10", "R_25"]));
  const armedRef = useRef(false);
  const killedRef = useRef(false);
  const execRef = useRef(false);
  const activePositionRef = useRef<Position | null>(null);
  const unreconciledPositionsRef = useRef<number[]>([]);
  const reconcileGenerationRef = useRef(0);
  const historiesRef = useRef<Map<Page14Symbol, Tick[]>>(new Map(PAGE14_SYMBOLS.map((symbol) => [symbol, []])));
  const signalMapRef = useRef<Map<Page14Symbol, Page14Signal>>(new Map());
  const minStakeRef = useRef<Map<Page14Symbol, { up: number; down: number }>>(new Map());
  const subscriptionsRef = useRef<Map<Page14Symbol, string>>(new Map());
  const feedGenerationRef = useRef(0);
  const cooldownUntilRef = useRef(0);
  const settlementTimerRef = useRef<number | null>(null);
  const requestCloseRef = useRef<((position: Position, reason: string) => void) | null>(null);
  const equityRef = useRef(0);
  const riskStateRef = useRef<Page14RiskState>({ sessionStartEquity: 0, dayStartEquity: 0, currentEquity: 0, consecutiveLosses: 0, killed: false });
  const riskDayKeyRef = useRef(dayKey());
  const sessionPnlRef = useRef(0);
  const auditRef = useRef<TradeRow[]>([]);

  const [config, setConfig] = useState<Page14Config>({ ...PAGE14_DEFAULTS });
  const [multipliers, setMultipliers] = useState<Record<Page14Symbol, number>>({ ...PAGE14_MULTIPLIER_BY_SYMBOL });
  const [enabledSymbols, setEnabledSymbols] = useState<Set<Page14Symbol>>(new Set(["R_10", "R_25"]));
  const [feeds, setFeeds] = useState<FeedView[]>(() => PAGE14_SYMBOLS.map((symbol) => ({
    symbol,
    signal: computePage14Signal(symbol, [], PAGE14_DEFAULTS),
    minStakeUp: Number.POSITIVE_INFINITY,
    minStakeDown: Number.POSITIVE_INFINITY,
    error: null,
  })));
  const [armed, setArmed] = useState(false);
  const [position, setPosition] = useState<Position | null>(null);
  const [reconciliation, setReconciliation] = useState<"disconnected" | "checking" | "ready" | "issue">("disconnected");
  const [unreconciledCount, setUnreconciledCount] = useState(0);
  const [reconcileNonce, setReconcileNonce] = useState(0);
  const [riskState, setRiskState] = useState<Page14RiskState>(riskStateRef.current);
  const [sessionPnl, setSessionPnl] = useState(0);
  const [demoTrades, setDemoTrades] = useState(0);
  const [backtests, setBacktests] = useState<Partial<Record<Page14Symbol, Page14BacktestReport>>>({});
  const [backtestRunning, setBacktestRunning] = useState(false);
  const [audit, setAudit] = useState<TradeRow[]>([]);
  const [phase, setPhase] = useState("Connect with the existing Deriv session to seed R_10 and R_25.");
  const [notice, setNotice] = useState<string | null>(null);
  const [manualRealAck, setManualRealAck] = useState(false);

  configRef.current = config;
  multipliersRef.current = multipliers;
  enabledSymbolsRef.current = enabledSymbols;
  connectedRef.current = connected;
  accountKindRef.current = accountKind;
  currencyRef.current = currency || "USD";
  balanceRef.current = balance;
  killedRef.current = riskState.killed;

  const updateSignal = useCallback((symbol: Page14Symbol) => {
    const info = symbols.find((item) => item.symbol === symbol);
    const decimals = info?.pip ? Math.min(8, Math.max(0, Math.round(-Math.log10(info.pip)))) : 2;
    const signal = computePage14Signal(symbol, historiesRef.current.get(symbol) ?? [], configRef.current);
    signalMapRef.current.set(symbol, signal);
    setFeeds((current) => current.map((feed) => feed.symbol === symbol
      ? { ...feed, signal }
      : feed));
    return signal;
  }, [symbols]);

  const riskReadyForLive = enabledSymbols.size > 0 &&
    demoTrades >= DEMO_LIVE_GATE_TRADES &&
    [...enabledSymbols].every((symbol) => backtests[symbol]?.goNoGo === true);

  const syncEquity = useCallback((newBalance: number | null, nextAccountId: string) => {
    const today = dayKey();
    const currentBalance = newBalance !== null && newBalance > 0 ? newBalance : equityRef.current;
    const accountChanged = lastRiskAccountIdRef.current !== nextAccountId;
    if (accountChanged || riskStateRef.current.sessionStartEquity <= 0) {
      lastRiskAccountIdRef.current = nextAccountId;
      if (accountChanged) {
        armedRef.current = false;
        setArmed(false);
        setManualRealAck(false);
      }
      equityRef.current = currentBalance;
      riskDayKeyRef.current = today;
      const fresh: Page14RiskState = {
        sessionStartEquity: currentBalance,
        dayStartEquity: currentBalance,
        currentEquity: currentBalance,
        consecutiveLosses: 0,
        killed: false,
      };
      riskStateRef.current = fresh;
      sessionPnlRef.current = 0;
      auditRef.current = [];
      setSessionPnl(0);
      setAudit([]);
      setManualRealAck(false);
      setRiskState(fresh);
      return;
    }
    if (riskDayKeyRef.current !== today) {
      riskDayKeyRef.current = today;
      riskStateRef.current = { ...riskStateRef.current, dayStartEquity: currentBalance, currentEquity: currentBalance };
    } else {
      riskStateRef.current = { ...riskStateRef.current, currentEquity: currentBalance };
    }
    equityRef.current = currentBalance;
    setRiskState(riskStateRef.current);
  }, []);

  useEffect(() => {
    syncEquity(balance, accountId);
  }, [accountId, balance, syncEquity]);

  useEffect(() => {
    const session = sessionRef.current;
    if (!connected || !session) {
      setReconciliation("disconnected");
      return;
    }
    let alive = true;
    const generation = ++reconcileGenerationRef.current;
    setReconciliation("checking");
    setUnreconciledCount(0);
    unreconciledPositionsRef.current = [];

    void session.portfolio().then(async (portfolio) => {
      if (!alive || generation !== reconcileGenerationRef.current) return;
      const multiplierContracts = portfolio.filter((item) => item.contractType === "MULTUP" || item.contractType === "MULTDOWN");
      if (multiplierContracts.length === 0) {
        setReconciliation("ready");
        setPhase("Position reconciliation complete; waiting for a valid signal.");
        return;
      }
      if (multiplierContracts.length > 1) {
        unreconciledPositionsRef.current = multiplierContracts.map((item) => item.contractId);
        setUnreconciledCount(multiplierContracts.length);
        setReconciliation("issue");
        killedRef.current = true;
        riskStateRef.current = { ...riskStateRef.current, killed: true };
        setRiskState(riskStateRef.current);
        setNotice("Multiple open multiplier positions were found. New entries are locked; reconcile or close them before resetting risk.");
        return;
      }
      const item = multiplierContracts[0];
      if (!(PAGE14_SYMBOLS as readonly string[]).includes(item.symbol)) {
        unreconciledPositionsRef.current = [item.contractId];
        setUnreconciledCount(1);
        setReconciliation("issue");
        setNotice("An open multiplier contract on an unsupported symbol was found; new entries are locked.");
        return;
      }
      const symbol = item.symbol as Page14Symbol;
      const restored: Position = {
        contractId: item.contractId,
        watchId: "",
        symbol,
        direction: item.contractType as MultiplierDirection,
        multiplier: item.multiplier || multipliersRef.current[symbol],
        stake: item.buyPrice,
        stopLoss: item.stopLoss,
        takeProfit: item.takeProfit,
        entrySpot: item.currentSpot,
        openedAt: item.startedAt > 0 ? item.startedAt * 1000 : Date.now(),
        heldTicks: 0,
        closing: false,
        accountKind: accountKindRef.current,
        pnl: 0,
        status: "reconciled open",
      };
      activePositionRef.current = restored;
      setPosition(restored);
      try {
        const watchId = await session.watch(item.contractId);
        if (!alive || generation !== reconcileGenerationRef.current) {
          if (watchId) void session.forget(watchId).catch(() => undefined);
          return;
        }
        if (activePositionRef.current?.contractId === item.contractId) {
          activePositionRef.current = { ...activePositionRef.current, watchId };
          setPosition(activePositionRef.current);
        }
        setReconciliation("ready");
        setPhase("Existing multiplier position reconciled and subscribed; no new entry until it settles.");
      } catch (error) {
        if (!alive) return;
        setReconciliation("issue");
        setNotice("Open multiplier position is restored, but the live contract watch failed: " + (error instanceof Error ? error.message : String(error)));
      }
    }).catch((error: Error) => {
      if (!alive || generation !== reconcileGenerationRef.current) return;
      setReconciliation("issue");
      setNotice("Portfolio reconciliation failed; Page 14 remains locked: " + error.message);
    });

    return () => {
      alive = false;
      reconcileGenerationRef.current += 1;
    };
  }, [accountId, connected, reconcileNonce, sessionRef]);

  const checkTradeRisk = useCallback((symbol: Page14Symbol, direction: MultiplierDirection) => {
    const today = dayKey();
    if (riskDayKeyRef.current !== today) {
      riskDayKeyRef.current = today;
      riskStateRef.current = { ...riskStateRef.current, dayStartEquity: riskStateRef.current.currentEquity };
      setRiskState(riskStateRef.current);
    }
    const bounds = minStakeRef.current.get(symbol);
    const minimumStake = direction === "MULTUP" ? bounds?.up ?? Number.POSITIVE_INFINITY : bounds?.down ?? Number.POSITIVE_INFINITY;
    return approvePage14Risk({
      equity: equityRef.current,
      minimumStake,
      state: riskStateRef.current,
      config: configRef.current,
    });
  }, []);

  const closePosition = useCallback((live: Position, reason: string) => {
    const session = sessionRef.current;
    const active = activePositionRef.current;
    if (!session || !active || active.contractId !== live.contractId || active.closing) return;
    active.closing = true;
    activePositionRef.current = { ...active };
    setPosition(activePositionRef.current);
    setPhase(reason + " — requesting market close for contract " + live.contractId + "…");
    void session.sell(live.contractId, 0).catch((error: Error) => {
      const current = activePositionRef.current;
      if (current?.contractId === live.contractId) {
        current.closing = false;
        activePositionRef.current = { ...current };
        setPosition(activePositionRef.current);
      }
      setNotice("Market close failed: " + error.message);
    });
  }, [sessionRef]);
  requestCloseRef.current = closePosition;

  const finalizePosition = useCallback((closed: Position, netPnl: number) => {
    const nextSessionPnl = roundMoney(sessionPnlRef.current + netPnl);
    sessionPnlRef.current = nextSessionPnl;
    setSessionPnl(nextSessionPnl);
    const nextRisk = updatePage14RiskState(riskStateRef.current, netPnl);
    const conservativeEquity = Math.max(0, Math.min(
      equityRef.current || riskStateRef.current.currentEquity,
      riskStateRef.current.sessionStartEquity + nextSessionPnl,
    ));
    nextRisk.currentEquity = conservativeEquity;
    riskStateRef.current = nextRisk;
    equityRef.current = conservativeEquity;
    setRiskState(nextRisk);

    const row: TradeRow = {
      timestamp: new Date().toISOString(),
      symbol: closed.symbol,
      direction: closed.direction,
      multiplier: closed.multiplier,
      stake: closed.stake,
      stopLoss: closed.stopLoss,
      takeProfit: closed.takeProfit,
      pnl: roundMoney(netPnl),
      accountKind: closed.accountKind,
      contractId: closed.contractId,
    };
    auditRef.current = [row, ...auditRef.current].slice(0, 500);
    setAudit(auditRef.current);
    if (closed.accountKind === "demo") setDemoTrades((count) => count + 1);
    activePositionRef.current = null;
    setPosition(null);
    execRef.current = false;
    cooldownUntilRef.current = Date.now() + 30_000;
    if (settlementTimerRef.current !== null) {
      window.clearTimeout(settlementTimerRef.current);
      settlementTimerRef.current = null;
    }

    const breaker = approvePage14Risk({
      equity: conservativeEquity,
      minimumStake: 0,
      state: nextRisk,
      config: configRef.current,
    });
    if (!breaker.approved) {
      armedRef.current = false;
      setArmed(false);
      setPhase("Risk breaker: " + breaker.reason + " New entries are locked.");
      setNotice(breaker.reason);
    } else {
      setPhase("Position settled " + (netPnl >= 0 ? "+$" : "-$") + Math.abs(netPnl).toFixed(2) + "; 30-second cooldown active.");
    }
  }, []);

  const handleContract = useCallback((raw: unknown) => {
    if (typeof raw !== "object" || raw === null) return;
    const root = raw as Record<string, unknown>;
    const contract = typeof root.proposal_open_contract === "object" && root.proposal_open_contract !== null
      ? root.proposal_open_contract as Record<string, unknown>
      : root;
    const active = activePositionRef.current;
    const contractId = numberValue(contract.contract_id);
    if (!active || contractId !== active.contractId) return;
    const profit = numberValue(contract.profit);
    const status = typeof contract.status === "string" ? contract.status.toLowerCase() : "open";
    const sold = contract.is_sold === 1 || contract.is_sold === true || contract.is_sold === "1" || ["won", "lost", "sold"].includes(status);
    const updated: Position = { ...active, pnl: profit, status };
    if (sold) {
      const finalProfit = Number.isFinite(Number(contract.profit)) ? numberValue(contract.profit) : 0;
      if (active.watchId) void sessionRef.current?.forget(active.watchId).catch(() => undefined);
      finalizePosition(updated, finalProfit);
      return;
    }
    activePositionRef.current = updated;
    setPosition(updated);
  }, [finalizePosition, sessionRef]);

  useEffect(() => {
    bindContractListener(handleContract);
    return () => bindContractListener(null);
  }, [bindContractListener, handleContract]);

  useEffect(() => {
    bindNavigationGuard(() =>
      execRef.current || activePositionRef.current
        ? "Page 14 has an order or live multiplier position; close or settle it before navigating."
        : null,
    );
    return () => bindNavigationGuard(null);
  }, [bindNavigationGuard]);

  const placeTrade = useCallback(async (symbol: Page14Symbol, direction: MultiplierDirection, origin: "auto" | "manual") => {
    if (!connectedRef.current) {
      if (origin === "manual") onConnect();
      return;
    }
    if (reconciliation !== "ready") {
      if (origin === "manual") setNotice("Position reconciliation must complete before entry.");
      return;
    }
    if (execRef.current || activePositionRef.current || Date.now() < cooldownUntilRef.current) return;
    if (accountKindRef.current !== "demo" && accountKindRef.current !== "real") {
      setNotice("Select a connected Demo or Real account before trading.");
      return;
    }
    if (accountKindRef.current === "real" && !manualRealAck) {
      setNotice("Check the live-account acknowledgement before enabling real-money orders.");
      return;
    }
    const equity = equityRef.current;
    const approval = checkTradeRisk(symbol, direction);
    if (!approval.approved) {
      armedRef.current = false;
      setArmed(false);
      setPhase("Risk Manager blocked entry: " + approval.reason);
      setNotice(approval.reason);
      return;
    }
    if (accountKindRef.current === "real" && !riskReadyForLive) {
      armedRef.current = false;
      setArmed(false);
      setPhase("Real-account gate closed: validation and a 1,000-trade Demo loop are required.");
      setNotice("Real trading remains disabled until every enabled symbol passes out-of-sample validation and 1,000 Demo trades settle.");
      return;
    }
    if (accountKindRef.current === "real" && !manualRealAck) {
      setNotice("Real-account trading requires checking the explicit live-risk acknowledgement.");
      return;
    }
    const session = sessionRef.current;
    const signal = signalMapRef.current.get(symbol);
    const info = symbols.find((item) => item.symbol === symbol);
    if (!session || !signal || signal.direction !== direction || signal.atr <= 0 || signal.spot <= 0) {
      if (origin === "manual") onNotice("No valid ATR/EMA signal is available for " + symbol + ".", "bad");
      return;
    }
    const multiplier = multipliersRef.current[symbol];
    const exits = multiplierExitAmounts({
      spot: signal.spot,
      atr: signal.atr,
      stake: approval.stake,
      multiplier,
      stopAtr: configRef.current.stopAtr,
      takeProfitAtr: configRef.current.takeProfitAtr,
    });
    if (exits.stopLoss > approval.maxLoss + 0.005) {
      setNotice("Computed stop loss exceeds the approved per-trade risk cap; trade blocked.");
      return;
    }

    execRef.current = true;
    setPhase("Risk approved at " + (approval.stake / Math.max(1, equity) * 100).toFixed(2) + "% equity; pricing " + direction + " " + symbol + "…");
    try {
      const request: QuoteRequest = {
        symbol,
        contract: direction,
        stake: approval.stake,
        currency: currencyRef.current,
        multiplier,
        limitOrder: { takeProfit: exits.takeProfit, stopLoss: exits.stopLoss },
      };
      const quote = await session.quote(request);
      const contractId = await session.buy(quote.id, quote.ask);
      const next: Position = {
        contractId,
        watchId: "",
        symbol,
        direction,
        multiplier,
        stake: quote.ask,
        stopLoss: exits.stopLoss,
        takeProfit: exits.takeProfit,
        entrySpot: signal.spot,
        openedAt: Date.now(),
        heldTicks: 0,
        closing: false,
        accountKind: accountKindRef.current,
        pnl: 0,
        status: "open",
      };
      activePositionRef.current = next;
      setPosition(next);
      execRef.current = false;
      setPhase(direction + " opened on " + symbol + " · stake $" + quote.ask.toFixed(2) + " · SL $" + exits.stopLoss.toFixed(2) + " · TP $" + exits.takeProfit.toFixed(2));
      try {
        const watchId = await session.watch(contractId);
        if (activePositionRef.current?.contractId === contractId) {
          activePositionRef.current = { ...activePositionRef.current, watchId };
          setPosition(activePositionRef.current);
        } else if (watchId) {
          void session.forget(watchId).catch(() => undefined);
        }
      } catch (error) {
        setNotice("Position opened, but live tracking subscription failed: " + (error instanceof Error ? error.message : String(error)));
      }
      if (!info) setPhase("Position opened; pip metadata unavailable, using conservative exit values.");
      settlementTimerRef.current = window.setTimeout(() => {
        const live = activePositionRef.current;
        if (live?.contractId === contractId) {
          armedRef.current = false;
          setArmed(false);
          setPhase("Position tracking timed out; AUTO-EXEC paused, position remains open for manual close.");
        }
      }, 10 * 60_000);
    } catch (error) {
      execRef.current = false;
      const message = error instanceof Error ? error.message : String(error);
      setPhase("Entry rejected: " + message);
      setNotice(message);
      if (origin === "manual") onNotice(message, "bad");
    }
  }, [checkTradeRisk, manualRealAck, onConnect, onNotice, reconciliation, riskReadyForLive, sessionRef, symbols]);

  const maybeAutoTradeRef = useRef<() => void>(() => undefined);
  const maybeAutoTrade = useCallback(() => {
    if (!connectedRef.current || !armedRef.current || execRef.current || activePositionRef.current || killedRef.current) return;
    if (Date.now() < cooldownUntilRef.current) return;
    const globalRiskGate = approvePage14Risk({
      equity: riskStateRef.current.currentEquity,
      minimumStake: 0,
      state: riskStateRef.current,
      config: configRef.current,
    });
    if (!globalRiskGate.approved) {
      armedRef.current = false;
      setArmed(false);
      setPhase("Risk breaker paused AUTO-EXEC: " + globalRiskGate.reason);
      return;
    }
    const candidates = PAGE14_SYMBOLS.filter((symbol) => enabledSymbolsRef.current.has(symbol));
    for (const symbol of candidates) {
      const signal = signalMapRef.current.get(symbol);
      if (!signal?.direction) continue;
      const approval = checkTradeRisk(symbol, signal.direction);
      if (!approval.approved) {
        setPhase("Risk Manager skipped " + symbol + ": " + approval.reason);
        continue;
      }
      void placeTrade(symbol, signal.direction, "auto");
      return;
    }
  }, [checkTradeRisk, placeTrade]);
  maybeAutoTradeRef.current = maybeAutoTrade;

  useEffect(() => {
    const session = sessionRef.current;
    if (!connected || !session) {
      armedRef.current = false;
      setArmed(false);
      return;
    }
    let alive = true;
    const previousTickHandler = session.onTickAny;
    const subscriptions = new Map<Page14Symbol, string>();
    const generation = Date.now();

    const tickHandler = (rawSymbol: string, tick: Tick) => {
      previousTickHandler?.(rawSymbol, tick);
      if (!alive || !(PAGE14_SYMBOLS as readonly string[]).includes(rawSymbol) || !Number.isFinite(tick.quote) || tick.quote <= 0) return;
      const symbol = rawSymbol as Page14Symbol;
      const nextTicks = [...(historiesRef.current.get(symbol) ?? []), tick].slice(-MAX_HISTORY);
      historiesRef.current.set(symbol, nextTicks);
      const signal = computePage14Signal(symbol, nextTicks, configRef.current);
      signalMapRef.current.set(symbol, signal);
      setFeeds((current) => current.map((feed) => feed.symbol === symbol ? { ...feed, signal } : feed));

      const open = activePositionRef.current;
      if (open?.symbol === symbol && !open.closing) {
        const updated = { ...open, heldTicks: open.heldTicks + 1 };
        activePositionRef.current = updated;
        setPosition(updated);
        if (updated.heldTicks >= configRef.current.timeStopTicks) requestCloseRef.current?.(updated, "Time stop");
      }
      maybeAutoTradeRef.current();
    };
    session.onTickAny = tickHandler;

    const initialize = async (symbol: Page14Symbol) => {
      try {
        const [history, offers] = await Promise.all([
          session.history(symbol, 250, "ticks"),
          session.contractsFor(symbol),
        ]);
        if (!alive || generation !== feedGenerationRef.current) return;
        const merged = [...history].filter((tick) => tick.quote > 0).slice(-MAX_HISTORY);
        historiesRef.current.set(symbol, merged);
        const signal = computePage14Signal(symbol, merged, configRef.current);
        signalMapRef.current.set(symbol, signal);
        const up = offers.filter((offer) => offer.contractType.toUpperCase() === "MULTUP");
        const down = offers.filter((offer) => offer.contractType.toUpperCase() === "MULTDOWN");
        const minimum = (items: typeof offers) => items.length === 0
          ? Number.POSITIVE_INFINITY
          : Math.min(...items.map((offer) => offer.minContractStake && offer.minContractStake > 0 ? offer.minContractStake : offer.defaultStake || 1));
        minStakeRef.current.set(symbol, { up: minimum(up), down: minimum(down) });
        setFeeds((current) => current.map((feed) => feed.symbol === symbol
          ? { ...feed, signal, minStakeUp: minimum(up), minStakeDown: minimum(down), error: up.length === 0 || down.length === 0 ? "Multiplier contract not listed by contracts_for." : null }
          : feed));
      } catch (error) {
        if (alive) setFeeds((current) => current.map((feed) => feed.symbol === symbol
          ? { ...feed, error: error instanceof Error ? error.message : String(error) }
          : feed));
      }
      if (!alive || generation !== feedGenerationRef.current) return;
      try {
        const sub = await session.subscribeTicksFor(symbol);
        if (!alive || generation !== feedGenerationRef.current) {
          if (sub) void session.forget(sub).catch(() => undefined);
          return;
        }
        if (sub) subscriptions.set(symbol, sub);
      } catch (error) {
        if (alive) setFeeds((current) => current.map((feed) => feed.symbol === symbol
          ? { ...feed, error: error instanceof Error ? error.message : String(error) }
          : feed));
      }
    };

    feedGenerationRef.current = generation;
    void Promise.all(PAGE14_SYMBOLS.map((symbol) => initialize(symbol)));
    return () => {
      alive = false;
      if (session.onTickAny === tickHandler) session.onTickAny = previousTickHandler ?? null;
      for (const subscription of subscriptions.values()) if (subscription) void session.forget(subscription).catch(() => undefined);
    };
  }, [connected, sessionRef]);

  useEffect(() => {
    bindContractListener((raw) => {
      const message = typeof raw === "object" && raw !== null ? raw as Record<string, unknown> : null;
      const contract = message && typeof message.proposal_open_contract === "object" && message.proposal_open_contract !== null
        ? message.proposal_open_contract as Record<string, unknown>
        : message;
      const active = activePositionRef.current;
      if (!contract || !active || numberValue(contract.contract_id) !== active.contractId) return;
      const status = typeof contract.status === "string" ? contract.status.toLowerCase() : "open";
      const profit = numberValue(contract.profit);
      const sold = contract.is_sold === true || contract.is_sold === 1 || contract.is_sold === "1" || ["won", "lost", "sold"].includes(status);
      if (sold) {
        const finalPnl = numberValue(contract.profit);
        if (active.watchId) void sessionRef.current?.forget(active.watchId).catch(() => undefined);
        finalizePosition(active, finalPnl);
        return;
      }
      const updated = { ...active, pnl: profit, status };
      activePositionRef.current = updated;
      setPosition(updated);
    });
    return () => bindContractListener(null);
  }, [bindContractListener, finalizePosition, sessionRef]);

  useEffect(() => {
    bindNavigationGuard(() => activePositionRef.current || execRef.current || unreconciledPositionsRef.current.length > 0
      ? "Page 14 has a pending entry or open multiplier position; close or settle it before leaving."
      : null);
    return () => bindNavigationGuard(null);
  }, [bindNavigationGuard]);

  useEffect(() => {
    if (position) {
      const directionMultiplier = position.direction === "MULTUP" ? 1 : -1;
      const current = feeds.find((feed) => feed.symbol === position.symbol)?.signal.spot ?? position.entrySpot;
      const relativeMove = ((current - position.entrySpot) / Math.max(position.entrySpot, 1e-12)) * directionMultiplier;
      const floating = roundMoney(position.stake * position.multiplier * relativeMove);
      if (Number.isFinite(floating) && floating !== position.pnl) {
        const updated = { ...position, pnl: floating };
        activePositionRef.current = updated;
        setPosition(updated);
      }
    }
  }, [feeds, position]);

  const startAuto = useCallback(() => {
    if (!connectedRef.current) {
      onConnect();
      return;
    }
    if (reconciliation !== "ready") {
      setNotice("Position reconciliation is still pending or failed; trading remains locked.");
      return;
    }
    if (killedRef.current) {
      setNotice("Kill switch is engaged. Reconcile and manually reset the risk state before restarting.");
      return;
    }
    const riskGate = approvePage14Risk({
      equity: riskStateRef.current.currentEquity,
      minimumStake: 0,
      state: riskStateRef.current,
      config: configRef.current,
    });
    if (!riskGate.approved) {
      setNotice("Risk Manager remains locked: " + riskGate.reason);
      return;
    }
    if (accountKindRef.current === "real" && !riskReadyForLive) {
      setNotice("Real entries are locked until out-of-sample validation passes and 1,000 Demo trades settle.");
      return;
    }
    if (accountKindRef.current === "real" && !manualRealAck) {
      setNotice("Check the explicit live-account acknowledgement before enabling Real AUTO-EXEC.");
      return;
    }
    armedRef.current = !armedRef.current;
    setArmed(armedRef.current);
    setPhase(armedRef.current ? "AUTO-EXEC ARMED — waiting for valid ATR/EMA signals." : "AUTO-EXEC PAUSED.");
  }, [manualRealAck, onConnect, reconciliation, riskReadyForLive]);

  const closeOpenPosition = useCallback(() => {
    const active = activePositionRef.current;
    if (!active || active.closing) return;
    active.closing = true;
    activePositionRef.current = { ...active };
    setPosition(activePositionRef.current);
    setPhase("Manual market close requested for " + active.symbol + " #" + active.contractId + "…");
    void sessionRef.current?.sell(active.contractId, 0).catch((error: Error) => {
      const current = activePositionRef.current;
      if (current?.contractId === active.contractId) {
        current.closing = false;
        activePositionRef.current = { ...current };
        setPosition(activePositionRef.current);
      }
      setNotice("Close request failed: " + error.message);
    });
  }, [sessionRef]);
  requestCloseRef.current = closeOpenPosition;

  const engageKillSwitch = useCallback(() => {
    armedRef.current = false;
    setArmed(false);
    killedRef.current = true;
    riskStateRef.current = { ...riskStateRef.current, killed: true };
    setRiskState(riskStateRef.current);
    setPhase("KILL SWITCH ENGAGED — all new entries disabled.");
    const active = activePositionRef.current;
    if (active) closeOpenPosition();
    const session = sessionRef.current;
    if (session) {
      void Promise.allSettled(unreconciledPositionsRef.current.map((contractId) => session.sell(contractId, 0)));
    }
  }, [closeOpenPosition, sessionRef]);

  const resetRiskState = useCallback(() => {
    if (activePositionRef.current || execRef.current) return;
    killedRef.current = false;
    const next: Page14RiskState = { ...riskStateRef.current, killed: false, consecutiveLosses: 0 };
    riskStateRef.current = next;
    setRiskState(next);
    setPhase("Risk latch cleared by operator; day and session equity baselines remain unchanged.");
  }, []);

  const runValidation = useCallback(async () => {
    const session = sessionRef.current;
    if (!session) {
      onConnect();
      return;
    }
    const selected = PAGE14_SYMBOLS.filter((symbol) => enabledSymbolsRef.current.has(symbol));
    if (selected.length === 0) {
      setNotice("Enable at least one index for validation.");
      return;
    }
    setBacktestRunning(true);
    setPhase("Downloading up to 5,000 ticks per enabled market for out-of-sample validation…");
    const reportUpdates: Partial<Record<Page14Symbol, Page14BacktestReport>> = {};
    try {
      await Promise.all(selected.map(async (symbol) => {
        const ticks = await session.history(symbol, BACKTEST_TICKS, "ticks");
        const pipSize = symbols.find((item) => item.symbol === symbol)?.pip ?? 0.01;
        reportUpdates[symbol] = runPage14Backtest({
          symbol,
          ticks,
          pipSize,
          multiplier: multipliersRef.current[symbol],
          config: configRef.current,
        });
      }));
      setBacktests((previous) => ({ ...previous, ...reportUpdates }));
      const failures = Object.entries(reportUpdates).filter(([, report]) => report && !report.goNoGo).length;
      setPhase(failures === 0 ? "Validation complete; out-of-sample reports are available." : "Validation complete; one or more markets failed the Go/No-Go gate.");
    } catch (error) {
      setNotice("Validation fetch failed: " + (error instanceof Error ? error.message : String(error)));
      setPhase("Validation did not complete.");
    } finally {
      setBacktestRunning(false);
    }
  }, [onConnect, sessionRef, symbols]);

  const resetSession = useCallback(() => {
    if (activePositionRef.current || execRef.current) return;
    sessionPnlRef.current = 0;
    setSessionPnl(0);
    setDemoTrades(0);
    setManualRealAck(false);
    auditRef.current = [];
    setAudit([]);
    const reset: Page14RiskState = {
      ...riskStateRef.current,
      sessionStartEquity: equityRef.current,
      dayStartEquity: equityRef.current,
      currentEquity: equityRef.current,
      consecutiveLosses: 0,
      killed: false,
    };
    riskStateRef.current = reset;
    killedRef.current = false;
    setRiskState(reset);
    setPhase("Session ledger reset. Out-of-sample reports remain visible but the Demo trade gate restarted.");
  }, []);

  const exportCsv = useCallback(() => {
    if (audit.length === 0) return;
    const csv = page14AuditCsv(audit);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "page-14-multiplier-audit-" + new Date().toISOString().slice(0, 10) + ".csv";
    anchor.click();
    URL.revokeObjectURL(url);
  }, [audit]);

  const averageWin = audit.reduce((sum, trade) => sum + Math.max(0, trade.pnl), 0);
  const averageLoss = audit.reduce((sum, trade) => sum + Math.abs(Math.min(0, trade.pnl)), 0);
  const profitFactor = averageLoss > 0 ? (averageWin / averageLoss).toFixed(2) : averageWin > 0 ? "∞" : "—";
  const equityFloor = riskState.sessionStartEquity * config.equityFloorPct;
  const dailyPnl = riskState.currentEquity - riskState.dayStartEquity;
  const realGateReady = enabledSymbols.size > 0 && demoTrades >= DEMO_LIVE_GATE_TRADES &&
    [...enabledSymbols].every((symbol) => backtests[symbol]?.goNoGo === true);

  return (
    <main className="min-h-[calc(100vh-3.5rem)] overflow-x-hidden bg-slate-950 px-3 py-3 text-slate-100 sm:px-5">
      <div className="mx-auto max-w-7xl space-y-3">
        <header className="rounded-xl border border-cyan-500/25 bg-gradient-to-r from-slate-900 via-slate-900 to-cyan-950/40 p-3 sm:p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap gap-1.5 text-[9px] font-bold uppercase tracking-wider">
                <span className="rounded border border-cyan-400/40 bg-cyan-500/10 px-2 py-1 text-cyan-200">Page 14 · ATR Multiplier Risk Engine</span>
                <span className="rounded border border-amber-400/40 bg-amber-500/10 px-2 py-1 text-amber-200">Fixed-Fractional · No Loss Progression</span>
              </div>
              <h2 className="mt-2 text-lg font-extrabold tracking-tight sm:text-2xl">TREND + ATR MULTIPLIER ENGINE</h2>
              <p className="mt-1 max-w-3xl text-[11px] leading-relaxed text-slate-300">
                Uses the existing connected Deriv session. R_10 and R_25 start enabled; each trade is sized from current equity at a fixed risk fraction, never escalated after losses, and gated by an out-of-sample / Demo validation latch before Real-account execution.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select aria-label="Trading account" value={accountId} disabled={!connected || accounts.length <= 1 || Boolean(position) || unreconciledCount > 0 || execRef.current} onChange={(event) => onAccountChange(event.target.value)} className="max-w-[155px] rounded-lg border border-slate-700 bg-slate-950 px-2 py-2 text-[10px]">
                {accounts.map((account) => <option key={account.id} value={account.id}>{account.id} · {account.kind}</option>)}
              </select>
              <span className="font-mono text-xs">{balance === null ? "—" : balance.toFixed(2)} {currency}</span>
              {!connected ? <button type="button" onClick={onConnect} className="rounded-lg bg-cyan-300 px-3 py-2 text-xs font-bold text-slate-950">Connect</button> : null}
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-700/70 pt-3">
            <button type="button" onClick={() => {
              if (!connectedRef.current) { onConnect(); return; }
              if (riskStateRef.current.killed) { setNotice("Kill switch is latched. Reset risk state manually before restart."); return; }
              if (accountKindRef.current === "real" && !realGateReady) { setNotice("Real account is locked until all enabled markets pass validation and 1,000 Demo trades settle."); return; }
              armedRef.current = !armedRef.current;
              setArmed(armedRef.current);
              setPhase(armedRef.current ? "AUTO-EXEC ARMED — waiting for an ATR/EMA signal." : "AUTO-EXEC PAUSED.");
            }} className={"rounded-lg px-3 py-2 text-xs font-extrabold " + (armed ? "bg-cyan-300 text-slate-950" : "border border-cyan-400/40 bg-cyan-400/10 text-cyan-200")}>
              {armed ? "AUTO-EXEC: ARMED" : "AUTO-EXEC: PAUSED"}
            </button>
            <button type="button" disabled={!connected || Boolean(position) || execRef.current} onClick={() => {
              const candidate = PAGE14_SYMBOLS.find((symbol) => enabledSymbols.has(symbol) && signalMapRef.current.get(symbol)?.direction);
              if (candidate) void placeTrade(candidate, signalMapRef.current.get(candidate)!.direction!, "manual");
              else setNotice("No enabled market currently has a valid signal.");
            }} className="rounded-lg border border-emerald-400/40 bg-emerald-400/10 px-3 py-2 text-xs font-bold text-emerald-200 disabled:opacity-40">FIRE VALID SIGNAL</button>
            <button type="button" onClick={engageKillSwitch} className="rounded-lg bg-rose-600 px-3 py-2 text-xs font-bold text-white">KILL SWITCH</button>
            <button type="button" onClick={closeOpenPosition} disabled={!position} className="rounded-lg border border-rose-400/40 px-3 py-2 text-xs font-semibold text-rose-200 disabled:opacity-40">Close Position</button>
            <div role="status" className="min-w-[220px] flex-1 text-[10px] text-slate-200">{phase}</div>
          </div>
          {notice ? <p role="alert" className="mt-2 text-[10px] text-amber-200">{notice}</p> : null}
        </header>

        <section className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
          <Metric label="Live Equity" value={"$" + riskState.currentEquity.toFixed(2)} />
          <Metric label="Session P&L" value={(sessionPnl >= 0 ? "+$" : "-$") + Math.abs(sessionPnl).toFixed(2)} tone={sessionPnl >= 0 ? "green" : "red"} />
          <Metric label="Daily P&L" value={(dailyPnl >= 0 ? "+$" : "-$") + Math.abs(dailyPnl).toFixed(2)} tone={dailyPnl >= 0 ? "green" : "red"} />
          <Metric label="Profit Factor" value={profitFactor} />
          <Metric label="Demo Trades" value={demoTrades + "/" + DEMO_LIVE_GATE_TRADES} />
          <Metric label="Consecutive Losses" value={String(riskState.consecutiveLosses)} tone={riskState.consecutiveLosses >= config.maxConsecutiveLosses ? "red" : "normal"} />
          <Metric label="Equity Floor" value={"$" + equityFloor.toFixed(2)} tone="amber" />
          <Metric label="Live Gate" value={realGateReady ? "GO" : "DEMO ONLY"} tone={realGateReady ? "green" : "amber"} />
        </section>

        <section className="grid min-w-0 gap-3 lg:grid-cols-[minmax(0,1.3fr)_minmax(300px,.8fr)]">
          <article className="min-w-0 rounded-xl border border-slate-800 bg-slate-900/80 p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">Market Regime & Signals</h3>
              <span className="text-[9px] text-slate-400">EMA {config.emaFast}/{config.emaSlow} · ATR {config.atrBandLow.toFixed(1)}–{config.atrBandHigh.toFixed(1)}× median · slope ≥ {config.slopeThreshold.toFixed(1)}</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[700px] text-left text-[10px]">
                <thead className="text-[9px] uppercase text-slate-500"><tr><th className="pb-2">Enable / Index</th><th>Trend</th><th>EMA fast / slow</th><th>ATR / ratio</th><th>Norm slope</th><th>Multiplier</th><th>Min stake</th><th>Action</th></tr></thead>
                <tbody>
                  {feeds.map((feed) => {
                    const enabled = enabledSymbols.has(feed.symbol);
                    const multiplier = multipliers[feed.symbol];
                    const selectedMin = feed.signal.direction === "MULTDOWN" ? feed.minStakeDown : feed.minStakeUp;
                    return (
                      <tr key={feed.symbol} className="border-t border-slate-800/80">
                        <td className="py-2"><label className="flex items-center gap-1.5"><input type="checkbox" checked={enabled} onChange={(event) => setEnabledSymbols((current) => {
                          const next = new Set(current);
                          if (event.target.checked) next.add(feed.symbol);
                          else next.delete(feed.symbol);
                          return next;
                        })} /><span className="font-mono font-bold">{feed.symbol}</span></label></td>
                        <td className={"font-mono font-semibold " + (feed.signal.direction ? "text-emerald-300" : "text-slate-500")}>{feed.signal.direction ?? "WAIT"}</td>
                        <td className="font-mono text-slate-300">{feed.signal.emaFast.toFixed(3)} / {feed.signal.emaSlow.toFixed(3)}</td>
                        <td className="font-mono text-slate-300">{feed.signal.atr.toFixed(4)} / {feed.signal.atrRatio.toFixed(2)}×</td>
                        <td className="font-mono text-slate-300">{feed.signal.slope.toFixed(2)}</td>
                        <td><select value={multiplier} onChange={(event) => setMultipliers((current) => ({ ...current, [feed.symbol]: Number(event.target.value) }))} className="rounded border border-slate-700 bg-slate-950 px-1 py-1 font-mono text-[10px]"><option value={30}>30×</option><option value={50}>50×</option><option value={75}>75×</option><option value={100}>100×</option><option value={150}>150×</option><option value={200}>200×</option></select></td>
                        <td className="font-mono text-slate-300">{Number.isFinite(selectedMin) ? "$" + selectedMin.toFixed(2) : "—"}</td>
                        <td><button type="button" disabled={!connected || !enabled || !feed.signal.direction || Boolean(position) || execRef.current} onClick={() => feed.signal.direction && void placeTrade(feed.symbol, feed.signal.direction, "manual")} className="rounded border border-cyan-400/30 px-2 py-1 text-[9px] text-cyan-200 disabled:opacity-35">Trade</button></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="mt-2 grid grid-cols-1 gap-1 sm:grid-cols-2">
              {feeds.map((feed) => <p key={feed.symbol} className="truncate text-[9px] text-slate-500">{feed.symbol}: {feed.signal.reason}{feed.error ? " · " + feed.error : ""}</p>)}
            </div>
          </article>

          <article className="min-w-0 rounded-xl border border-slate-800 bg-slate-900/80 p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">Fixed-Fractional Risk Manager</h3>
              <span className="text-[9px] text-emerald-300">Risk cap {riskState.currentEquity > 0 ? (config.riskPerTrade * 100).toFixed(2) : "0"}% of equity</span>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <label className="rounded-lg border border-slate-800 bg-slate-950 p-2 text-[9px] text-slate-400">Risk / trade (%)<input type="number" min="0.5" max="2" step="0.1" value={(config.riskPerTrade * 100).toFixed(1)} onChange={(event) => setConfig((current) => ({ ...current, riskPerTrade: Math.min(0.02, Math.max(0.005, (Number(event.target.value) || 0.5) / 100)) }))} className="mt-1 w-full bg-transparent font-mono text-sm text-slate-100" /></label>
              <label className="rounded-lg border border-slate-800 bg-slate-950 p-2 text-[9px] text-slate-400">Slope threshold<input type="number" min="0.4" max="1" step="0.05" value={config.slopeThreshold} onChange={(event) => setConfig((current) => ({ ...current, slopeThreshold: Math.min(1, Math.max(0.4, Number(event.target.value) || 0.6)) }))} className="mt-1 w-full bg-transparent font-mono text-sm text-slate-100" /></label>
              <label className="rounded-lg border border-slate-800 bg-slate-950 p-2 text-[9px] text-slate-400">ATR high band<input type="number" min="1" max="3" step="0.1" value={config.atrBandHigh} onChange={(event) => setConfig((current) => ({ ...current, atrBandHigh: Math.max(current.atrBandLow + 0.1, Number(event.target.value) || 1.8) }))} className="mt-1 w-full bg-transparent font-mono text-sm text-slate-100" /></label>
              <label className="rounded-lg border border-slate-800 bg-slate-950 p-2 text-[9px] text-slate-400">Stop distance (ATR)<input type="number" min="0.5" max="2" step="0.1" value={config.stopAtr} onChange={(event) => setConfig((current) => ({ ...current, stopAtr: Math.max(0.5, Number(event.target.value) || 1) }))} className="mt-1 w-full bg-transparent font-mono text-sm text-slate-100" /></label>
              <label className="rounded-lg border border-slate-800 bg-slate-950 p-2 text-[9px] text-slate-400">Target distance (ATR)<input type="number" min="1" max="3" step="0.1" value={config.takeProfitAtr} onChange={(event) => setConfig((current) => ({ ...current, takeProfitAtr: Math.max(1, Number(event.target.value) || 1.6) }))} className="mt-1 w-full bg-transparent font-mono text-sm text-slate-100" /></label>
              <label className="rounded-lg border border-slate-800 bg-slate-950 p-2 text-[9px] text-slate-400">Time stop (ticks)<input type="number" min="10" max="300" step="5" value={config.timeStopTicks} onChange={(event) => setConfig((current) => ({ ...current, timeStopTicks: Math.min(300, Math.max(10, Math.trunc(Number(event.target.value) || 60))) }))} className="mt-1 w-full bg-transparent font-mono text-sm text-slate-100" /></label>
            </div>
            <p className="mt-2 rounded-lg border border-amber-500/20 bg-amber-500/5 p-2 text-[9px] leading-relaxed text-amber-100/80">
              Stop/target price distances are mapped to account-currency limit_order amounts using stake × multiplier × ATR/spot and clamped to the stake at stop-out. If the exchange minimum exceeds the 1.5% risk budget, the trade is rejected.
            </p>
          </article>
        </section>

        <section className="grid min-w-0 gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(330px,.8fr)]">
          <article className="rounded-xl border border-slate-800 bg-slate-900/80 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div><h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">Out-of-Sample Validation Gate</h3><p className="mt-1 text-[9px] text-slate-500">70/30 chronological split · one-tick slippage each side · 1% stake commission haircut · intraday time stop (no overnight funding modeled) · 1,000 Monte Carlo paths</p></div>
              <button type="button" disabled={!connected || backtestRunning || enabledSymbols.size === 0} onClick={() => void runValidation()} className="rounded-lg border border-cyan-400/40 bg-cyan-400/10 px-3 py-2 text-[10px] font-bold text-cyan-200 disabled:opacity-40">{backtestRunning ? "VALIDATING…" : "RUN 5,000-TICK VALIDATION"}</button>
            </div>
            <div className="mt-2 space-y-1.5">
              {[...enabledSymbols].map((symbol) => {
                const report = backtests[symbol];
                return <div key={symbol} className="grid grid-cols-[auto_1fr_auto] items-center gap-2 rounded border border-slate-800 bg-slate-950/70 px-2 py-2 text-[9px]">
                  <span className="font-mono font-bold">{symbol}</span>
                  <span className="min-w-0 truncate text-slate-400">{report ? report.outOfSampleTrades + " OOS trades · exp $" + report.expectancy.toFixed(3) + " · DD " + report.maxDrawdownPct.toFixed(1) + "% · RoR " + (report.riskOfRuinPct === null ? "n/a" : report.riskOfRuinPct.toFixed(1) + "%") : "Not validated"}</span>
                  <span className={"font-bold " + (report?.goNoGo ? "text-emerald-300" : report ? "text-rose-300" : "text-amber-300")}>{report ? report.goNoGo ? "GO" : "NO-GO" : "PENDING"}</span>
                </div>;
              })}
            </div>
            {Object.values(backtests).some((report) => report && !report.goNoGo) ? <p className="mt-2 text-[9px] text-rose-300">{Object.entries(backtests).filter(([, report]) => report && !report.goNoGo).map(([symbol, report]) => symbol + ": " + report?.reasons.join(" ")).join(" · ")}</p> : null}
          </article>

          <article className="rounded-xl border border-slate-800 bg-slate-900/80 p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2"><h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">Hard Breakers & Session Gate</h3><span className={riskState.killed ? "text-[9px] font-bold text-rose-300" : "text-[9px] text-slate-500"}>{riskState.killed ? "KILLED" : accountKind.toUpperCase()}</span></div>
            <div className="grid grid-cols-2 gap-2 text-[10px]">
              <Metric label="Day P&L" value={(dailyPnlPct(riskState) >= 0 ? "+" : "") + (dailyPnlPct(riskState) * 100).toFixed(2) + "%"} tone={dailyPnlPct(riskState) >= 0 ? "green" : "red"} />
              <Metric label="Daily loss limit" value="−6%" tone="amber" />
              <Metric label="Daily profit lock" value="+8%" tone="amber" />
              <Metric label="Session equity floor" value={(config.equityFloorPct * 100).toFixed(0) + "% · $" + (riskState.sessionStartEquity * config.equityFloorPct).toFixed(2)} tone="amber" />
              <Metric label="Portfolio Sync" value={reconciliation.toUpperCase()} tone={reconciliation === "ready" ? "green" : reconciliation === "issue" ? "red" : "amber"} />
            </div>
            {unreconciledCount > 0 ? <p className="mt-2 text-[9px] text-rose-300">{unreconciledCount} open multiplier positions need reconciliation; risk controls remain locked.</p> : null}
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {reconciliation === "issue" ? <button type="button" onClick={() => setReconcileNonce((nonce) => nonce + 1)} disabled={!connected} className="rounded border border-amber-400/40 px-2.5 py-1.5 text-[9px] text-amber-200 disabled:opacity-40">Reconcile Portfolio</button> : null}
              <button type="button" onClick={resetRiskState} disabled={Boolean(position) || unreconciledCount > 0 || execRef.current} className="rounded border border-slate-700 px-2.5 py-1.5 text-[9px] text-slate-200 disabled:opacity-40">Reset Risk Latch</button>
              <button type="button" onClick={resetSession} disabled={Boolean(position) || unreconciledCount > 0 || execRef.current} className="rounded border border-slate-700 px-2.5 py-1.5 text-[9px] text-slate-200 disabled:opacity-40">Reset Session Ledger</button>
              <span className="text-[9px] text-slate-500">Real gate: every enabled market GO + 1,000 closed Demo trades.</span>
              {accountKind === "real" ? <label className="flex items-center gap-1.5 text-[9px] text-rose-200"><input type="checkbox" checked={manualRealAck} onChange={(event) => setManualRealAck(event.target.checked)} />I confirm real-money multiplier risk.</label> : null}
            </div>
          </article>
        </section>

        {position ? <section className="rounded-xl border border-cyan-400/35 bg-cyan-500/5 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-cyan-100">Open Multiplier Position · {position.symbol} · {position.direction}</h3>
            <span className={"font-mono text-xs " + (position.pnl >= 0 ? "text-emerald-300" : "text-rose-300")}>{position.pnl >= 0 ? "+" : ""}${position.pnl.toFixed(2)} · {position.heldTicks}/{config.timeStopTicks} ticks</span>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-5">
            <Metric label="Contract ID" value={String(position.contractId)} />
            <Metric label="Multiplier" value={position.multiplier + "×"} />
            <Metric label="Stake" value={"$" + position.stake.toFixed(2)} />
            <Metric label="Attached SL" value={"$" + position.stopLoss.toFixed(2)} tone="red" />
            <Metric label="Attached TP" value={"$" + position.takeProfit.toFixed(2)} tone="green" />
          </div>
        </section> : null}

        <section className="rounded-xl border border-slate-800 bg-slate-900/80 p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2"><h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">Trade Audit</h3><button type="button" disabled={audit.length === 0} onClick={exportCsv} className="rounded-lg border border-slate-700 px-2.5 py-1.5 text-[9px] text-slate-200 disabled:opacity-40">Export CSV</button></div>
          {audit.length === 0 ? <p className="text-[10px] text-slate-500">No settled trades yet. AUTO-EXEC starts paused.</p> : <div className="max-h-60 space-y-1 overflow-y-auto">
            {audit.slice(0, 50).map((trade) => <div key={trade.contractId} className="grid grid-cols-[auto_1fr_auto] gap-2 rounded border border-slate-800 bg-slate-950/75 px-2 py-1.5 text-[9px]">
              <span className="font-mono text-slate-500">{trade.timestamp.slice(11, 19)}</span><span className="truncate">{trade.symbol} {trade.direction} {trade.multiplier}× · ${trade.stake.toFixed(2)} · SL ${trade.stopLoss.toFixed(2)} / TP ${trade.takeProfit.toFixed(2)}</span><span className={trade.pnl >= 0 ? "font-mono text-emerald-300" : "font-mono text-rose-300"}>{trade.pnl >= 0 ? "+" : ""}${trade.pnl.toFixed(2)}</span>
            </div>)}
          </div>}
        </section>
      </div>
    </main>
  );
}

function dailyPnlPct(state: Page14RiskState): number {
  return state.dayStartEquity > 0 ? (state.currentEquity - state.dayStartEquity) / state.dayStartEquity : 0;
}
