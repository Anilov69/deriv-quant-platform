import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactElement } from "react";
import {
  buildValidatedMarketOrder,
  clampNum,
  computeMarketTickContext,
  MT5_DEFAULT_GLOBAL_COOLDOWN_MS,
  MT5_DEFAULT_MAX_POSITIONS,
  MT5_DEFAULT_RISK_USD,
  MT5_DEFAULT_SESSION_SL,
  MT5_DEFAULT_SESSION_TP,
  MT5_MIN_WARM_TICKS,
  MT5_SYMBOLS,
  MT5_TICK_BUFFER_MAX,
  MT5_UNIVERSE,
  mt5SymbolMeta,
  parseBridgeMessage,
  serializeAccountCommand,
  serializeAuthCommand,
  serializeCloseAllCommand,
  serializeSubscribeCommand,
  serializeTelemetryCommand,
  validateBridgeWsUrl,
} from "./mt5Strategies/mt5MathAndProtocol";
import type {
  MarketTickContext,
  Mt5AccountSnapshot,
  Mt5OpenPosition,
  Mt5OrderSide,
  Mt5TickSample,
} from "./mt5Strategies/mt5MathAndProtocol";
import {
  compileCustomStrategyPlugin,
  createBuiltinStrategies,
  emptyStrategyStats,
  exportCustomStrategiesJson,
  getPrimitiveDescriptor,
  importCustomStrategiesJson,
  loadCustomStrategySpecs,
  saveCustomStrategySpecs,
  sanitizeCustomStrategySpec,
  TRIGGER_PRIMITIVE_CATALOG,
} from "./mt5Strategies/strategyRegistry";
import type {
  CustomDirectionMode,
  CustomStrategySpec,
  CustomTriggerPrimitive,
  Mt5StrategyPlugin,
  StrategyTelemetryStats,
} from "./mt5Strategies/strategyRegistry";

const LS_STEALTH_URL_KEY = "mt5_stealth_url";
const LS_STEALTH_TOKEN_KEY = "mt5_stealth_token";

type AuthPhase = "locked" | "authenticating" | "authenticated";
type UniverseFilter = "all" | "jump" | "vol1s";

interface RiskGovernorConfig {
  defaultRiskUsd: number;
  manualSlAtrMult: number;
  manualRewardToRisk: number;
  maxOpenPositions: number;
  globalCooldownMs: number;
  sessionStopLossUsd: number;
  sessionTakeProfitUsd: number;
}

export interface Mt5AuditEntry {
  id: string;
  timestampIso: string;
  kind: "AUTH" | "SIGNAL" | "ORDER" | "FILL" | "REJECT" | "RISK" | "PANIC";
  strategyId: string;
  symbol: string;
  side: string;
  riskUsd: number;
  stopLoss: number | null;
  takeProfit: number | null;
  detail: string;
}

export function formatAuditLogsCsv(entries: readonly Mt5AuditEntry[]): string {
  const esc = (val: string | number | null): string => {
    if (val === null || val === undefined) return "";
    const s = String(val);
    if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const header = [
    "timestamp_iso",
    "kind",
    "strategy_id",
    "symbol",
    "side",
    "risk_usd",
    "stop_loss",
    "take_profit",
    "detail",
  ].join(",");
  const lines = entries.map((e) =>
    [
      esc(e.timestampIso),
      esc(e.kind),
      esc(e.strategyId),
      esc(e.symbol),
      esc(e.side),
      esc(e.riskUsd.toFixed(2)),
      esc(e.stopLoss),
      esc(e.takeProfit),
      esc(e.detail),
    ].join(",")
  );
  return [header, ...lines].join("\n");
}

function readPersistedStealthCreds(): { url: string; token: string; remembered: boolean } {
  if (typeof window === "undefined") {
    return { url: "", token: "", remembered: false };
  }
  try {
    const savedUrl = window.localStorage.getItem(LS_STEALTH_URL_KEY) ?? "";
    const savedToken = window.localStorage.getItem(LS_STEALTH_TOKEN_KEY) ?? "";
    if (savedUrl && savedToken) {
      return { url: savedUrl, token: savedToken, remembered: true };
    }
  } catch {
    // Ignore storage access errors in restricted webviews
  }
  return { url: "", token: "", remembered: false };
}

function clearPersistedStealthCreds(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(LS_STEALTH_URL_KEY);
    window.localStorage.removeItem(LS_STEALTH_TOKEN_KEY);
  } catch {
    // Ignore storage errors
  }
}

/* ------------------------------------------------------------------ */
/* Unauthenticated Gate — Renders ONLY Clean Password-Manager Form    */
/* ------------------------------------------------------------------ */

interface OperatorLoginGateProps {
  urlInput: string;
  tokenInput: string;
  rememberDevice: boolean;
  authPhase: AuthPhase;
  authError: string | null;
  onUrlChange: (val: string) => void;
  onTokenChange: (val: string) => void;
  onRememberChange: (checked: boolean) => void;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
}

function OperatorLoginGate({
  urlInput,
  tokenInput,
  rememberDevice,
  authPhase,
  authError,
  onUrlChange,
  onTokenChange,
  onRememberChange,
  onSubmit,
}: OperatorLoginGateProps): ReactElement {
  const busy = authPhase === "authenticating";

  return (
    <div className="min-h-screen w-full max-w-[100vw] overflow-x-hidden bg-slate-950 px-4 py-10 text-slate-100 flex items-center justify-center">
      <div className="w-full max-w-sm rounded-2xl border border-slate-800 bg-slate-900/90 p-6 shadow-2xl">
        <div className="mb-5">
          <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium tracking-wide text-emerald-300">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            OPERATOR GATE · ENCRYPTED WSS
          </div>
          <h1 className="mt-3 text-lg font-semibold tracking-tight text-slate-100">
            Bridge Session Authentication
          </h1>
          <p className="mt-1 text-xs leading-relaxed text-slate-400">
            Authenticate against your self-hosted bridge endpoint. Workspace modules remain unmounted until token handshake succeeds.
          </p>
        </div>

        <form onSubmit={onSubmit} className="space-y-4">
          <div>
            <label htmlFor="mt5-bridge-url" className="block text-xs font-medium text-slate-300">
              Bridge WSS Endpoint
            </label>
            <input
              id="mt5-bridge-url"
              type="text"
              name="username"
              autoComplete="username"
              required
              disabled={busy}
              value={urlInput}
              onChange={(e) => onUrlChange(e.target.value)}
              placeholder="wss://<tunnel>.trycloudflare.com/ws"
              className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-400 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="mt5-bridge-token" className="block text-xs font-medium text-slate-300">
              Operator Secret Token
            </label>
            <input
              id="mt5-bridge-token"
              type="password"
              name="password"
              autoComplete="current-password"
              required
              disabled={busy}
              value={tokenInput}
              onChange={(e) => onTokenChange(e.target.value)}
              placeholder="24+ character MT5_BRIDGE_TOKEN"
              className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-400 focus:outline-none"
            />
          </div>

          <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={rememberDevice}
              disabled={busy}
              onChange={(e) => onRememberChange(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-900 text-emerald-500 focus:ring-emerald-500"
            />
            <span>
              <span className="font-medium text-slate-200">Remember on this device</span>
              <span className="block text-[11px] text-slate-400">
                Unchecked keeps credentials in volatile RAM only and wipes on tab close.
              </span>
            </span>
          </label>

          {authError ? (
            <div
              role="alert"
              className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
            >
              {authError}
            </div>
          ) : null}

          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg bg-emerald-500 px-4 py-2.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {busy ? "Verifying Bridge Token Handshake…" : "Unlock Execution Terminal"}
          </button>
        </form>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Main Page 10 Component                                             */
/* ------------------------------------------------------------------ */

export default function Mt5StealthTerminalPage(): ReactElement {
  // 1. ALL useRef declarations strictly hoisted at the very top (zero stale closures / zero TDZ)
  const wsRef = useRef<WebSocket | null>(null);
  const authPhaseRef = useRef<AuthPhase>("locked");
  const intentionalCloseRef = useRef<boolean>(false);
  const authProbeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const tickBuffersRef = useRef<Record<string, Mt5TickSample[]>>({});
  const contextsRef = useRef<Record<string, MarketTickContext>>({});
  const autoTradeRef = useRef<boolean>(false);
  const strategiesRef = useRef<Mt5StrategyPlugin[]>([]);
  const riskConfigRef = useRef<RiskGovernorConfig>({
    defaultRiskUsd: MT5_DEFAULT_RISK_USD,
    manualSlAtrMult: 1.8,
    manualRewardToRisk: 2.2,
    maxOpenPositions: MT5_DEFAULT_MAX_POSITIONS,
    globalCooldownMs: MT5_DEFAULT_GLOBAL_COOLDOWN_MS,
    sessionStopLossUsd: MT5_DEFAULT_SESSION_SL,
    sessionTakeProfitUsd: MT5_DEFAULT_SESSION_TP,
  });
  const openPositionsRef = useRef<Mt5OpenPosition[]>([]);
  const knownPositionsMapRef = useRef<Map<string, Mt5OpenPosition>>(new Map());
  const ticketStrategyMapRef = useRef<Map<string, string>>(new Map());
  const pendingStrategyQueueRef = useRef<Array<{ strategyId: string; symbol: string; ts: number }>>([]);
  const inFlightOrderUntilRef = useRef<number>(0);
  const lastGlobalOrderAtRef = useRef<number>(0);
  const lastStrategyOrderAtRef = useRef<Record<string, number>>({});
  const baselineEquityRef = useRef<number | null>(null);
  const realizedClosedPnlRef = useRef<number>(0);
  const circuitTripReasonRef = useRef<string | null>(null);

  // 2. React State declarations
  const initialCreds = useMemo(() => readPersistedStealthCreds(), []);
  const [urlInput, setUrlInput] = useState<string>(initialCreds.url);
  const [tokenInput, setTokenInput] = useState<string>(initialCreds.token);
  const [rememberDevice, setRememberDevice] = useState<boolean>(initialCreds.remembered);
  const [authPhase, setAuthPhase] = useState<AuthPhase>("locked");
  const [authError, setAuthError] = useState<string | null>(null);

  const [builtinStrategies, setBuiltinStrategies] = useState<Mt5StrategyPlugin[]>(() => createBuiltinStrategies());
  const [customSpecs, setCustomSpecs] = useState<CustomStrategySpec[]>(() => loadCustomStrategySpecs());
  const [strategyStats, setStrategyStats] = useState<Record<string, StrategyTelemetryStats>>({});
  const [expandedStrategyIds, setExpandedStrategyIds] = useState<Record<string, boolean>>({
    "jump-liquidity-vacuum": true,
  });

  const [autoTradeEnabled, setAutoTradeEnabled] = useState<boolean>(false);
  const [circuitBreakerNotice, setCircuitBreakerNotice] = useState<string | null>(null);
  const [riskConfig, setRiskConfig] = useState<RiskGovernorConfig>({
    defaultRiskUsd: MT5_DEFAULT_RISK_USD,
    manualSlAtrMult: 1.8,
    manualRewardToRisk: 2.2,
    maxOpenPositions: MT5_DEFAULT_MAX_POSITIONS,
    globalCooldownMs: MT5_DEFAULT_GLOBAL_COOLDOWN_MS,
    sessionStopLossUsd: MT5_DEFAULT_SESSION_SL,
    sessionTakeProfitUsd: MT5_DEFAULT_SESSION_TP,
  });

  const [account, setAccount] = useState<Mt5AccountSnapshot | null>(null);
  const [baselineEquity, setBaselineEquity] = useState<number | null>(null);
  const [positions, setPositions] = useState<Mt5OpenPosition[]>([]);
  const [contexts, setContexts] = useState<Record<string, MarketTickContext>>({});
  const [universeFilter, setUniverseFilter] = useState<UniverseFilter>("all");
  const [framesReceived, setFramesReceived] = useState<number>(0);
  const [lastHeartbeatIso, setLastHeartbeatIso] = useState<string>("");
  const [statusBanner, setStatusBanner] = useState<{ tone: "ok" | "warn" | "err"; text: string } | null>(null);
  const [auditLogs, setAuditLogs] = useState<Mt5AuditEntry[]>([]);

  // Strategy Creator / Editor Drawer State
  const [builderOpen, setBuilderOpen] = useState<boolean>(false);
  const [editingCustomId, setEditingCustomId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState<string>("Post-Jump Recoil Custom");
  const [draftTagline, setDraftTagline] = useState<string>("");
  const [draftSymbols, setDraftSymbols] = useState<string[]>(["Jump 25 Index", "Jump 50 Index", "Jump 75 Index"]);
  const [draftPrimitive, setDraftPrimitive] = useState<CustomTriggerPrimitive>("post_shock_stabilization");
  const [draftThreshold, setDraftThreshold] = useState<number>(6);
  const [draftSecondary, setDraftSecondary] = useState<number>(1.4);
  const [draftDirection, setDraftDirection] = useState<CustomDirectionMode>("mean_reversion");
  const [draftRiskUsd, setDraftRiskUsd] = useState<number>(MT5_DEFAULT_RISK_USD);
  const [draftSlAtrMult, setDraftSlAtrMult] = useState<number>(1.9);
  const [draftRewardToRisk, setDraftRewardToRisk] = useState<number>(2.4);
  const [draftCooldownMs, setDraftCooldownMs] = useState<number>(4000);

  // Import/Export JSON Modal State
  const [jsonDrawerOpen, setJsonDrawerOpen] = useState<boolean>(false);
  const [jsonTextBuffer, setJsonTextBuffer] = useState<string>("");
  const [jsonFeedback, setJsonFeedback] = useState<string | null>(null);

  // Combine built-in + compiled custom strategies
  const allStrategies = useMemo<Mt5StrategyPlugin[]>(() => {
    const compiledCustom = customSpecs.map((spec) => compileCustomStrategyPlugin(spec));
    return [...builtinStrategies, ...compiledCustom];
  }, [builtinStrategies, customSpecs]);

  // Mirror state into refs synchronously for ws.onmessage
  useEffect(() => {
    authPhaseRef.current = authPhase;
  }, [authPhase]);

  useEffect(() => {
    autoTradeRef.current = autoTradeEnabled;
  }, [autoTradeEnabled]);

  useEffect(() => {
    strategiesRef.current = allStrategies;
  }, [allStrategies]);

  useEffect(() => {
    riskConfigRef.current = riskConfig;
  }, [riskConfig]);

  useEffect(() => {
    openPositionsRef.current = positions;
  }, [positions]);

  useEffect(() => {
    circuitTripReasonRef.current = circuitBreakerNotice;
  }, [circuitBreakerNotice]);

  // Inject <meta name="robots" content="noindex, nofollow" /> on mount
  useEffect(() => {
    if (typeof document === "undefined") return;
    let created = false;
    let meta = document.querySelector('meta[name="robots"]') as HTMLMetaElement | null;
    const prevContent = meta?.getAttribute("content") ?? null;
    if (!meta) {
      meta = document.createElement("meta");
      meta.setAttribute("name", "robots");
      document.head.appendChild(meta);
      created = true;
    }
    meta.setAttribute("content", "noindex, nofollow");
    return () => {
      if (!meta) return;
      if (created) {
        meta.remove();
      } else if (prevContent !== null) {
        meta.setAttribute("content", prevContent);
      }
    };
  }, []);

  const appendAudit = useCallback((entry: Omit<Mt5AuditEntry, "id" | "timestampIso">) => {
    const record: Mt5AuditEntry = {
      ...entry,
      id: Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6),
      timestampIso: new Date().toISOString(),
    };
    setAuditLogs((prev) => [record, ...prev].slice(0, 250));
  }, []);

  const cleanupTimersAndSocket = useCallback(() => {
    if (authProbeTimerRef.current !== null) {
      clearTimeout(authProbeTimerRef.current);
      authProbeTimerRef.current = null;
    }
    if (pollTimerRef.current !== null) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (wsRef.current) {
      intentionalCloseRef.current = true;
      try {
        wsRef.current.close(1000, "Client closed session");
      } catch {
        // Ignore socket close error
      }
      wsRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      cleanupTimersAndSocket();
    };
  }, [cleanupTimersAndSocket]);

  const sendRawWs = useCallback((jsonPayload: string): boolean => {
    const sock = wsRef.current;
    if (!sock || sock.readyState !== WebSocket.OPEN) return false;
    sock.send(jsonPayload);
    return true;
  }, []);

  const dispatchValidatedOrder = useCallback(
    (params: {
      strategyId: string;
      strategyName: string;
      symbol: string;
      side: Mt5OrderSide;
      riskUsd: number;
      slAtrMult: number;
      rewardToRisk: number;
      reason: string;
      bypassAutoLocks?: boolean;
    }): boolean => {
      const ctx = contextsRef.current[params.symbol];
      if (!ctx || ctx.bid <= 0 || ctx.ask <= 0) {
        setStatusBanner({ tone: "err", text: `No live bid/ask quote yet for ${params.symbol}.` });
        return false;
      }

      const now = Date.now();
      const riskCfg = riskConfigRef.current;

      if (!params.bypassAutoLocks) {
        if (circuitTripReasonRef.current) return false;
        if (openPositionsRef.current.length >= riskCfg.maxOpenPositions) return false;
        if (now < inFlightOrderUntilRef.current) return false;
        if (now - lastGlobalOrderAtRef.current < riskCfg.globalCooldownMs) return false;
      }

      const payload = buildValidatedMarketOrder({
        symbol: params.symbol,
        side: params.side,
        bid: ctx.bid,
        ask: ctx.ask,
        atr15: ctx.atr15,
        spread: ctx.spread,
        digits: ctx.digits,
        riskUsd: params.riskUsd,
        slAtrMult: params.slAtrMult,
        rewardToRisk: params.rewardToRisk,
      });

      if (!payload) {
        appendAudit({
          kind: "REJECT",
          strategyId: params.strategyId,
          symbol: params.symbol,
          side: params.side,
          riskUsd: params.riskUsd,
          stopLoss: null,
          takeProfit: null,
          detail: "Blocked by client transit-slippage bracket validator.",
        });
        return false;
      }

      const sent = sendRawWs(JSON.stringify(payload));
      if (!sent) {
        setStatusBanner({ tone: "err", text: "WebSocket not open — order blocked." });
        return false;
      }

      inFlightOrderUntilRef.current = now + 2200;
      lastGlobalOrderAtRef.current = now;
      lastStrategyOrderAtRef.current[params.strategyId] = now;
      pendingStrategyQueueRef.current.push({
        strategyId: params.strategyId,
        symbol: params.symbol,
        ts: now,
      });
      if (pendingStrategyQueueRef.current.length > 25) {
        pendingStrategyQueueRef.current.shift();
      }

      setStrategyStats((prev) => {
        const cur = prev[params.strategyId] ?? emptyStrategyStats();
        return {
          ...prev,
          [params.strategyId]: {
            ...cur,
            fired: cur.fired + 1,
            lastTriggeredAt: now,
            lastSignalText: `${params.side.toUpperCase()} ${params.symbol} @ SL ${payload.stop_loss} / TP ${payload.take_profit}`,
          },
        };
      });

      appendAudit({
        kind: "ORDER",
        strategyId: params.strategyId,
        symbol: params.symbol,
        side: params.side,
        riskUsd: payload.risk_usd,
        stopLoss: payload.stop_loss,
        takeProfit: payload.take_profit,
        detail: params.reason,
      });

      setStatusBanner({
        tone: "ok",
        text: `Dispatched ${params.side.toUpperCase()} ${params.symbol} ($${payload.risk_usd.toFixed(2)} risk | SL ${payload.stop_loss} | TP ${payload.take_profit})`,
      });
      return true;
    },
    [appendAudit, sendRawWs]
  );

  const evaluateStrategiesOnTicks = useCallback(
    (updatedSymbols: readonly string[]) => {
      if (!autoTradeRef.current || circuitTripReasonRef.current) return;
      const now = Date.now();
      const cfg = riskConfigRef.current;
      if (openPositionsRef.current.length >= cfg.maxOpenPositions) return;
      if (now < inFlightOrderUntilRef.current) return;
      if (now - lastGlobalOrderAtRef.current < cfg.globalCooldownMs) return;

      const activePlugins = strategiesRef.current.filter((s) => s.enabled);
      if (activePlugins.length === 0) return;

      const evalCountsDelta: Record<string, number> = {};

      for (const sym of updatedSymbols) {
        const ctx = contextsRef.current[sym];
        if (!ctx || !ctx.ready) continue;

        for (const plugin of activePlugins) {
          if (!plugin.targetSymbols.includes(sym)) continue;
          const lastStratTs = lastStrategyOrderAtRef.current[plugin.id] ?? 0;
          if (now - lastStratTs < plugin.cooldownMs) continue;

          evalCountsDelta[plugin.id] = (evalCountsDelta[plugin.id] ?? 0) + 1;
          const signal = plugin.evaluate(ctx);
          if (!signal) continue;

          appendAudit({
            kind: "SIGNAL",
            strategyId: plugin.id,
            symbol: signal.symbol,
            side: signal.side,
            riskUsd: plugin.riskUsd,
            stopLoss: null,
            takeProfit: null,
            detail: `${signal.telemetryBadge} — ${signal.reason}`,
          });

          const fired = dispatchValidatedOrder({
            strategyId: plugin.id,
            strategyName: plugin.name,
            symbol: signal.symbol,
            side: signal.side,
            riskUsd: plugin.riskUsd,
            slAtrMult: signal.slAtrMult,
            rewardToRisk: signal.rewardToRisk,
            reason: `[${plugin.name}] ${signal.reason}`,
          });

          if (fired) {
            if (Object.keys(evalCountsDelta).length > 0) {
              setStrategyStats((prev) => {
                const next = { ...prev };
                for (const [id, add] of Object.entries(evalCountsDelta)) {
                  const cur = next[id] ?? emptyStrategyStats();
                  next[id] = { ...cur, evaluated: cur.evaluated + add };
                }
                return next;
              });
            }
            return;
          }
        }
      }

      if (Object.keys(evalCountsDelta).length > 0) {
        setStrategyStats((prev) => {
          const next = { ...prev };
          for (const [id, add] of Object.entries(evalCountsDelta)) {
            const cur = next[id] ?? emptyStrategyStats();
            next[id] = { ...cur, evaluated: cur.evaluated + add };
          }
          return next;
        });
      }
    },
    [appendAudit, dispatchValidatedOrder]
  );

  const checkSessionCircuitBreakers = useCallback(
    (sessionNetUsd: number) => {
      const cfg = riskConfigRef.current;
      if (!autoTradeRef.current) return;
      if (cfg.sessionStopLossUsd > 0 && sessionNetUsd <= -Math.abs(cfg.sessionStopLossUsd)) {
        const msg = `Session Stop-Loss breaker tripped (${sessionNetUsd.toFixed(2)} USD <= -${cfg.sessionStopLossUsd.toFixed(2)} USD). Auto-execution paused.`;
        autoTradeRef.current = false;
        circuitTripReasonRef.current = msg;
        setAutoTradeEnabled(false);
        setCircuitBreakerNotice(msg);
        appendAudit({
          kind: "RISK",
          strategyId: "governor",
          symbol: "ALL",
          side: "-",
          riskUsd: 0,
          stopLoss: null,
          takeProfit: null,
          detail: msg,
        });
      } else if (cfg.sessionTakeProfitUsd > 0 && sessionNetUsd >= Math.abs(cfg.sessionTakeProfitUsd)) {
        const msg = `Session Take-Profit target locked (+${sessionNetUsd.toFixed(2)} USD >= +${cfg.sessionTakeProfitUsd.toFixed(2)} USD). Auto-execution paused.`;
        autoTradeRef.current = false;
        circuitTripReasonRef.current = msg;
        setAutoTradeEnabled(false);
        setCircuitBreakerNotice(msg);
        appendAudit({
          kind: "RISK",
          strategyId: "governor",
          symbol: "ALL",
          side: "-",
          riskUsd: 0,
          stopLoss: null,
          takeProfit: null,
          detail: msg,
        });
      }
    },
    [appendAudit]
  );

  const handleConnectSubmit = useCallback(
    (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      setAuthError(null);

      const urlCheck = validateBridgeWsUrl(urlInput);
      if (!urlCheck.valid) {
        setAuthError(urlCheck.error ?? "Invalid Bridge WSS URL.");
        return;
      }
      const cleanToken = tokenInput.trim();
      if (!cleanToken) {
        setAuthError("Enter your Operator Secret Token.");
        return;
      }

      cleanupTimersAndSocket();
      intentionalCloseRef.current = false;
      authPhaseRef.current = "authenticating";
      setAuthPhase("authenticating");

      let sock: WebSocket;
      try {
        sock = new WebSocket(urlCheck.normalized);
      } catch {
        authPhaseRef.current = "locked";
        setAuthPhase("locked");
        setAuthError("Unable to initialize WebSocket — verify wss:// URL syntax.");
        return;
      }
      wsRef.current = sock;

      sock.onopen = () => {
        // Step 1 of exact mt5_bridge.py wire protocol: immediately send auth JSON frame
        sock.send(serializeAuthCommand(cleanToken));

        // Probe account after 650ms in case bridge silently accepts auth and awaits first query;
        // UI remains strictly on Login Gate until a valid server packet actually arrives.
        authProbeTimerRef.current = setTimeout(() => {
          if (wsRef.current === sock && sock.readyState === WebSocket.OPEN && authPhaseRef.current === "authenticating") {
            sock.send(serializeAccountCommand());
          }
        }, 650);
      };

      sock.onmessage = (event) => {
        const rawText = typeof event.data === "string" ? event.data : "";
        const packet = parseBridgeMessage(rawText);
        if (!packet) return;

        if (packet.isError) {
          const errText = packet.errorMessage ?? "Invalid token or authentication rejected";
          if (authPhaseRef.current !== "authenticated") {
            cleanupTimersAndSocket();
            authPhaseRef.current = "locked";
            setAuthPhase("locked");
            setAuthError(
              /auth|token|unauth|forbid|1008|denied/i.test(errText)
                ? "Invalid token or authentication rejected"
                : `Invalid token or authentication rejected (${errText})`
            );
            return;
          }
          setStatusBanner({ tone: "err", text: errText });
          appendAudit({
            kind: "REJECT",
            strategyId: "bridge",
            symbol: "-",
            side: "-",
            riskUsd: 0,
            stopLoss: null,
            takeProfit: null,
            detail: errText,
          });
          return;
        }

        // First valid server packet after auth handshake transitions UI to AUTHENTICATED
        if (authPhaseRef.current !== "authenticated") {
          if (authProbeTimerRef.current !== null) {
            clearTimeout(authProbeTimerRef.current);
            authProbeTimerRef.current = null;
          }
          authPhaseRef.current = "authenticated";
          setAuthPhase("authenticated");
          setAuthError(null);

          if (rememberDevice && typeof window !== "undefined") {
            try {
              window.localStorage.setItem(LS_STEALTH_URL_KEY, urlCheck.normalized);
              window.localStorage.setItem(LS_STEALTH_TOKEN_KEY, cleanToken);
            } catch {
              // Ignore storage quota errors
            }
          } else {
            clearPersistedStealthCreds();
          }

          // Step 2 of exact mt5_bridge.py wire protocol: subscribe all 10 CFD symbols @ 0.5s + pull account & telemetry
          sock.send(serializeSubscribeCommand(MT5_SYMBOLS, 0.5));
          sock.send(serializeAccountCommand());
          sock.send(serializeTelemetryCommand(MT5_SYMBOLS));

          if (pollTimerRef.current !== null) clearInterval(pollTimerRef.current);
          pollTimerRef.current = setInterval(() => {
            if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
              wsRef.current.send(serializeAccountCommand());
            }
          }, 4000);

          appendAudit({
            kind: "AUTH",
            strategyId: "session",
            symbol: "ALL_10",
            side: "-",
            riskUsd: 0,
            stopLoss: null,
            takeProfit: null,
            detail: "Authenticated with MT5 bridge and subscribed to 10 Jump + Vol(1s) symbols @ 0.5s.",
          });
        }

        setFramesReceived((c) => c + 1);
        setLastHeartbeatIso(new Date().toLocaleTimeString());

        if (packet.account) {
          setAccount(packet.account);
          if (baselineEquityRef.current === null && packet.account.equity > 0) {
            baselineEquityRef.current = packet.account.equity;
            setBaselineEquity(packet.account.equity);
          }
          if (baselineEquityRef.current !== null) {
            const sessionNet = packet.account.equity - baselineEquityRef.current;
            checkSessionCircuitBreakers(sessionNet);
          }
        }

        if (packet.positions !== undefined) {
          const prevMap = knownPositionsMapRef.current;
          const nextMap = new Map<string, Mt5OpenPosition>();
          const now = Date.now();

          for (const pos of packet.positions) {
            nextMap.set(pos.ticket, pos);
            if (!ticketStrategyMapRef.current.has(pos.ticket)) {
              const matchIdx = pendingStrategyQueueRef.current.findIndex(
                (item) => item.symbol === pos.symbol && now - item.ts < 30000
              );
              if (matchIdx >= 0) {
                const matched = pendingStrategyQueueRef.current.splice(matchIdx, 1)[0];
                ticketStrategyMapRef.current.set(pos.ticket, matched.strategyId);
              }
            }
          }

          // Detect closed tickets to update per-strategy W/L and realized P&L
          for (const [oldTicket, oldPos] of prevMap.entries()) {
            if (!nextMap.has(oldTicket)) {
              realizedClosedPnlRef.current += oldPos.profit;
              const stratId = ticketStrategyMapRef.current.get(oldTicket);
              if (stratId) {
                setStrategyStats((prev) => {
                  const cur = prev[stratId] ?? emptyStrategyStats();
                  return {
                    ...prev,
                    [stratId]: {
                      ...cur,
                      wins: oldPos.profit >= 0 ? cur.wins + 1 : cur.wins,
                      losses: oldPos.profit < 0 ? cur.losses + 1 : cur.losses,
                      realizedPnl: Number((cur.realizedPnl + oldPos.profit).toFixed(2)),
                    },
                  };
                });
                ticketStrategyMapRef.current.delete(oldTicket);
              }
            }
          }

          knownPositionsMapRef.current = nextMap;
          openPositionsRef.current = packet.positions;
          setPositions(packet.positions);
        }

        if (packet.orderAck) {
          inFlightOrderUntilRef.current = 0;
          const ack = packet.orderAck;
          if (ack.ok && ack.ticket) {
            const recent = pendingStrategyQueueRef.current[pendingStrategyQueueRef.current.length - 1];
            if (recent) {
              ticketStrategyMapRef.current.set(ack.ticket, recent.strategyId);
            }
          }
          appendAudit({
            kind: ack.ok ? "FILL" : "REJECT",
            strategyId: "mt5_bridge",
            symbol: ack.symbol ?? "-",
            side: ack.side ?? "-",
            riskUsd: riskConfigRef.current.defaultRiskUsd,
            stopLoss: null,
            takeProfit: null,
            detail: `${ack.message}${ack.ticket ? ` (Ticket #${ack.ticket})` : ""}`,
          });
          setStatusBanner({
            tone: ack.ok ? "ok" : "err",
            text: ack.ok
              ? `MT5 Fill Confirmed${ack.ticket ? ` #${ack.ticket}` : ""}: ${ack.message}`
              : `MT5 Order Rejected: ${ack.message}`,
          });
        }

        if (packet.closeAllAck) {
          inFlightOrderUntilRef.current = 0;
          setStatusBanner({ tone: "warn", text: packet.closeAllAck });
          appendAudit({
            kind: "PANIC",
            strategyId: "panic_close_all",
            symbol: "ALL",
            side: "FLAT",
            riskUsd: 0,
            stopLoss: null,
            takeProfit: null,
            detail: packet.closeAllAck,
          });
        }

        if (packet.ticks.length > 0) {
          const updatedSyms: string[] = [];
          const nextContexts: Record<string, MarketTickContext> = { ...contextsRef.current };

          for (const sample of packet.ticks) {
            const buf = tickBuffersRef.current[sample.symbol] ?? [];
            const nextBuf = [...buf, sample].slice(-MT5_TICK_BUFFER_MAX);
            tickBuffersRef.current[sample.symbol] = nextBuf;
            const computed = computeMarketTickContext(nextBuf, sample.symbol);
            if (computed) {
              nextContexts[sample.symbol] = computed;
              updatedSyms.push(sample.symbol);
            }
          }

          contextsRef.current = nextContexts;
          setContexts(nextContexts);
          evaluateStrategiesOnTicks(updatedSyms);
        }
      };

      sock.onerror = () => {
        if (authPhaseRef.current !== "authenticated") {
          setAuthError("Invalid token or authentication rejected");
        }
      };

      sock.onclose = (ev) => {
        if (intentionalCloseRef.current) return;
        const wasAuthenticated = authPhaseRef.current === "authenticated";
        cleanupTimersAndSocket();
        autoTradeRef.current = false;
        setAutoTradeEnabled(false);
        authPhaseRef.current = "locked";
        setAuthPhase("locked");

        if (!wasAuthenticated || ev.code === 1008) {
          setAuthError("Invalid token or authentication rejected");
        } else {
          setAuthError(`Bridge connection closed (code ${ev.code}). Re-authenticate to resume.`);
        }
      };
    },
    [
      appendAudit,
      checkSessionCircuitBreakers,
      cleanupTimersAndSocket,
      evaluateStrategiesOnTicks,
      rememberDevice,
      tokenInput,
      urlInput,
    ]
  );

  const handleLockAndWipeSession = useCallback(() => {
    autoTradeRef.current = false;
    setAutoTradeEnabled(false);
    cleanupTimersAndSocket();
    clearPersistedStealthCreds();

    tickBuffersRef.current = {};
    contextsRef.current = {};
    openPositionsRef.current = [];
    knownPositionsMapRef.current.clear();
    ticketStrategyMapRef.current.clear();
    pendingStrategyQueueRef.current = [];
    baselineEquityRef.current = null;
    realizedClosedPnlRef.current = 0;
    circuitTripReasonRef.current = null;

    setUrlInput("");
    setTokenInput("");
    setRememberDevice(false);
    setAccount(null);
    setBaselineEquity(null);
    setPositions([]);
    setContexts({});
    setCircuitBreakerNotice(null);
    setStatusBanner(null);
    setAuthError(null);
    authPhaseRef.current = "locked";
    setAuthPhase("locked");
  }, [cleanupTimersAndSocket]);

  const handlePanicCloseAll = useCallback(() => {
    autoTradeRef.current = false;
    setAutoTradeEnabled(false);
    const ok = sendRawWs(serializeCloseAllCommand());
    appendAudit({
      kind: "PANIC",
      strategyId: "operator",
      symbol: "ALL",
      side: "CLOSE_ALL",
      riskUsd: 0,
      stopLoss: null,
      takeProfit: null,
      detail: ok ? 'Sent {"action":"close_all"} emergency flatten command.' : "Socket offline during panic flatten.",
    });
    setStatusBanner({
      tone: ok ? "warn" : "err",
      text: ok
        ? "PANIC CLOSE ALL transmitted to mt5_bridge.py — auto-execution paused."
        : "Cannot transmit close_all — WebSocket is disconnected.",
    });
  }, [appendAudit, sendRawWs]);

  const handleRefreshTelemetry = useCallback(() => {
    sendRawWs(serializeAccountCommand());
    sendRawWs(serializeTelemetryCommand(MT5_SYMBOLS));
    setStatusBanner({ tone: "ok", text: "Requested fresh MT5 account & 10-symbol telemetry snapshot." });
  }, [sendRawWs]);

  // Strategy mutations (Built-in & Custom)
  const toggleStrategyEnabled = useCallback(
    (id: string) => {
      if (builtinStrategies.some((b) => b.id === id)) {
        setBuiltinStrategies((prev) => prev.map((s) => (s.id === id ? { ...s, enabled: !s.enabled } : s)));
      } else {
        setCustomSpecs((prev) => {
          const next = prev.map((s) => (s.id === id ? { ...s, enabled: !s.enabled } : s));
          saveCustomStrategySpecs(next);
          return next;
        });
      }
    },
    [builtinStrategies]
  );

  const updateStrategyRiskOrRr = useCallback(
    (id: string, field: "riskUsd" | "rewardToRisk" | "cooldownMs", value: number) => {
      if (!Number.isFinite(value)) return;
      if (builtinStrategies.some((b) => b.id === id)) {
        setBuiltinStrategies((prev) =>
          prev.map((s) => {
            if (s.id !== id) return s;
            const nextVal =
              field === "riskUsd"
                ? Number(clampNum(value, 0.1, 25).toFixed(2))
                : field === "rewardToRisk"
                  ? Number(clampNum(value, 0.9, 8).toFixed(2))
                  : Math.round(clampNum(value, 500, 120000));
            return { ...s, [field]: nextVal };
          })
        );
      } else {
        setCustomSpecs((prev) => {
          const next = prev.map((s) => {
            if (s.id !== id) return s;
            const nextVal =
              field === "riskUsd"
                ? Number(clampNum(value, 0.1, 25).toFixed(2))
                : field === "rewardToRisk"
                  ? Number(clampNum(value, 0.9, 8).toFixed(2))
                  : Math.round(clampNum(value, 500, 120000));
            return { ...s, [field]: nextVal };
          });
          saveCustomStrategySpecs(next);
          return next;
        });
      }
    },
    [builtinStrategies]
  );

  const openNewStrategyDrawer = useCallback(() => {
    const desc = getPrimitiveDescriptor("post_shock_stabilization");
    setEditingCustomId(null);
    setDraftName("Custom Post-Shock Harvester");
    setDraftTagline("");
    setDraftSymbols(["Jump 25 Index", "Jump 50 Index", "Jump 75 Index"]);
    setDraftPrimitive("post_shock_stabilization");
    setDraftThreshold(desc.defaultThreshold);
    setDraftSecondary(desc.defaultSecondary);
    setDraftDirection("mean_reversion");
    setDraftRiskUsd(MT5_DEFAULT_RISK_USD);
    setDraftSlAtrMult(1.9);
    setDraftRewardToRisk(2.4);
    setDraftCooldownMs(4000);
    setBuilderOpen(true);
  }, []);

  const handleCloneStrategy = useCallback(
    (plugin: Mt5StrategyPlugin) => {
      const existingCustom = customSpecs.find((c) => c.id === plugin.id);
      if (existingCustom) {
        setEditingCustomId(null);
        setDraftName(`${existingCustom.name} (Copy)`);
        setDraftTagline(existingCustom.tagline);
        setDraftSymbols([...existingCustom.targetSymbols]);
        setDraftPrimitive(existingCustom.primitive);
        setDraftThreshold(existingCustom.threshold);
        setDraftSecondary(existingCustom.secondaryThreshold);
        setDraftDirection(existingCustom.directionMode);
        setDraftRiskUsd(existingCustom.riskUsd);
        setDraftSlAtrMult(existingCustom.slAtrMult);
        setDraftRewardToRisk(existingCustom.rewardToRisk);
        setDraftCooldownMs(existingCustom.cooldownMs);
      } else {
        const mappedPrimitive: CustomTriggerPrimitive =
          plugin.id === "jump-liquidity-vacuum"
            ? "post_shock_stabilization"
            : plugin.id === "vol-variance-ignition"
              ? "variance_compression"
              : "spread_normalized_excursion";
        const desc = getPrimitiveDescriptor(mappedPrimitive);
        setEditingCustomId(null);
        setDraftName(`${plugin.name} (Clone)`);
        setDraftTagline("");
        setDraftSymbols([...plugin.targetSymbols]);
        setDraftPrimitive(mappedPrimitive);
        setDraftThreshold(desc.defaultThreshold);
        setDraftSecondary(desc.defaultSecondary);
        setDraftDirection(plugin.id === "jump-liquidity-vacuum" ? "mean_reversion" : "continuation");
        setDraftRiskUsd(plugin.riskUsd);
        setDraftSlAtrMult(Number(plugin.params.slAtrMult ?? 1.8));
        setDraftRewardToRisk(plugin.rewardToRisk);
        setDraftCooldownMs(plugin.cooldownMs);
      }
      setBuilderOpen(true);
    },
    [customSpecs]
  );

  const handleEditCustomStrategy = useCallback(
    (id: string) => {
      const spec = customSpecs.find((item) => item.id === id);
      if (!spec) return;
      setEditingCustomId(spec.id);
      setDraftName(spec.name);
      setDraftTagline(spec.tagline);
      setDraftSymbols([...spec.targetSymbols]);
      setDraftPrimitive(spec.primitive);
      setDraftThreshold(spec.threshold);
      setDraftSecondary(spec.secondaryThreshold);
      setDraftDirection(spec.directionMode);
      setDraftRiskUsd(spec.riskUsd);
      setDraftSlAtrMult(spec.slAtrMult);
      setDraftRewardToRisk(spec.rewardToRisk);
      setDraftCooldownMs(spec.cooldownMs);
      setBuilderOpen(true);
    },
    [customSpecs]
  );

  const handleDeleteCustomStrategy = useCallback((id: string) => {
    setCustomSpecs((prev) => {
      const next = prev.filter((item) => item.id !== id);
      saveCustomStrategySpecs(next);
      return next;
    });
  }, []);

  const handleSaveDraftStrategy = useCallback(
    (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      const spec = sanitizeCustomStrategySpec(
        {
          id: editingCustomId ?? "custom-" + Date.now().toString(36),
          name: draftName,
          tagline: draftTagline,
          targetSymbols: draftSymbols,
          primitive: draftPrimitive,
          threshold: draftThreshold,
          secondaryThreshold: draftSecondary,
          directionMode: draftDirection,
          enabled: true,
          riskUsd: draftRiskUsd,
          slAtrMult: draftSlAtrMult,
          rewardToRisk: draftRewardToRisk,
          cooldownMs: draftCooldownMs,
        },
        editingCustomId ?? undefined
      );

      setCustomSpecs((prev) => {
        const exists = prev.some((item) => item.id === spec.id);
        const next = exists ? prev.map((item) => (item.id === spec.id ? spec : item)) : [...prev, spec];
        saveCustomStrategySpecs(next);
        return next;
      });
      setExpandedStrategyIds((prev) => ({ ...prev, [spec.id]: true }));
      setBuilderOpen(false);
      setStatusBanner({
        tone: "ok",
        text: `${editingCustomId ? "Updated" : "Added"} strategy "${spec.name}" in mt5_custom_strategies_v1.`,
      });
    },
    [
      draftCooldownMs,
      draftDirection,
      draftName,
      draftPrimitive,
      draftRewardToRisk,
      draftRiskUsd,
      draftSecondary,
      draftSlAtrMult,
      draftSymbols,
      draftTagline,
      draftThreshold,
      editingCustomId,
    ]
  );

  const handleExportStrategiesJson = useCallback(() => {
    const json = exportCustomStrategiesJson(customSpecs);
    setJsonTextBuffer(json);
    setJsonFeedback("Export ready — copy JSON below or paste custom strategy JSON to import.");
    setJsonDrawerOpen(true);
  }, [customSpecs]);

  const handleImportStrategiesJson = useCallback(() => {
    const result = importCustomStrategiesJson(jsonTextBuffer);
    if (!result.ok) {
      setJsonFeedback(result.error ?? "Import failed.");
      return;
    }
    setCustomSpecs((prev) => {
      const mergedMap = new Map<string, CustomStrategySpec>();
      for (const item of prev) mergedMap.set(item.id, item);
      for (const incoming of result.specs) mergedMap.set(incoming.id, incoming);
      const merged = Array.from(mergedMap.values());
      saveCustomStrategySpecs(merged);
      return merged;
    });
    setJsonFeedback(`Imported ${result.specs.length} custom strategy definition(s) into localStorage.`);
  }, [jsonTextBuffer]);

  const handleDownloadAuditCsv = useCallback(() => {
    if (typeof window === "undefined") return;
    const csv = formatAuditLogsCsv(auditLogs);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `mt5-audit-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }, [auditLogs]);

  const filteredUniverse = useMemo(() => {
    if (universeFilter === "all") return MT5_UNIVERSE;
    return MT5_UNIVERSE.filter((u) => u.family === universeFilter);
  }, [universeFilter]);

  const warmSymbolCount = useMemo(
    () => MT5_UNIVERSE.filter((u) => contexts[u.symbol]?.ready).length,
    [contexts]
  );

  const sessionNetUsd = useMemo(() => {
    if (account && baselineEquity !== null) {
      return Number((account.equity - baselineEquity).toFixed(2));
    }
    return Number(realizedClosedPnlRef.current.toFixed(2));
  }, [account, baselineEquity]);

  const activePrimitiveDesc = useMemo(() => getPrimitiveDescriptor(draftPrimitive), [draftPrimitive]);

  // STRICT STEALTH GATE: Keep terminal, strategy lab & market matrix 100% unmounted until WebSocket auth succeeds
  if (authPhase !== "authenticated") {
    return (
      <OperatorLoginGate
        urlInput={urlInput}
        tokenInput={tokenInput}
        rememberDevice={rememberDevice}
        authPhase={authPhase}
        authError={authError}
        onUrlChange={setUrlInput}
        onTokenChange={setTokenInput}
        onRememberChange={setRememberDevice}
        onSubmit={handleConnectSubmit}
      />
    );
  }

  return (
    <div className="min-h-screen w-full max-w-[100vw] overflow-x-hidden bg-slate-950 pb-14 text-slate-100">
      {/* Top Operator Command Header */}
      <header className="sticky top-0 z-30 border-b border-slate-800 bg-slate-950/95 px-3 py-2.5 backdrop-blur">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="h-2.5 w-2.5 rounded-full bg-emerald-400 shadow-[0_0_8px_#34d399]" />
            <div>
              <div className="text-xs font-semibold tracking-tight text-slate-100">
                MT5 QUANT TERMINAL · LIVE WSS
              </div>
              <div className="text-[10px] text-slate-400">
                {warmSymbolCount}/10 warm · {framesReceived} frames{lastHeartbeatIso ? ` · ${lastHeartbeatIso}` : ""}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                if (!autoTradeEnabled && circuitBreakerNotice) {
                  setCircuitBreakerNotice(null);
                  circuitTripReasonRef.current = null;
                }
                setAutoTradeEnabled((v) => !v);
              }}
              className={
                "rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition " +
                (autoTradeEnabled
                  ? "bg-emerald-500 text-slate-950 shadow"
                  : "border border-slate-700 bg-slate-900 text-slate-200 hover:border-emerald-400")
              }
            >
              {autoTradeEnabled ? "AUTO-EXEC: ARMED" : "AUTO-EXEC: PAUSED"}
            </button>

            <button
              type="button"
              onClick={handlePanicCloseAll}
              className="rounded-lg bg-rose-600 px-2.5 py-1.5 text-[11px] font-bold tracking-wide text-white shadow hover:bg-rose-500"
            >
              PANIC CLOSE ALL
            </button>

            <button
              type="button"
              onClick={handleLockAndWipeSession}
              className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] font-medium text-slate-300 hover:border-amber-400 hover:text-amber-200"
            >
              Lock &amp; Wipe Session
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-4 px-3 pt-3">
        {statusBanner ? (
          <div
            className={
              "rounded-xl border px-3 py-2 text-xs " +
              (statusBanner.tone === "ok"
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                : statusBanner.tone === "warn"
                  ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                  : "border-rose-500/40 bg-rose-500/10 text-rose-200")
            }
          >
            {statusBanner.text}
          </div>
        ) : null}

        {circuitBreakerNotice ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/50 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200">
            <span>{circuitBreakerNotice}</span>
            <button
              type="button"
              onClick={() => {
                if (account) {
                  baselineEquityRef.current = account.equity;
                  setBaselineEquity(account.equity);
                }
                circuitTripReasonRef.current = null;
                setCircuitBreakerNotice(null);
              }}
              className="rounded border border-amber-400/50 px-2 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/20"
            >
              Reset Session Baseline
            </button>
          </div>
        ) : null}

        {/* Live MT5 Account Telemetry Strip */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              MT5 Account Telemetry {account?.login ? `· #${account.login}` : ""}
            </span>
            <button
              type="button"
              onClick={handleRefreshTelemetry}
              className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-[10px] text-slate-300 hover:border-slate-500"
            >
              Sync Account
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            <div className="rounded-xl border border-slate-800/80 bg-slate-950/70 p-2.5">
              <div className="text-[10px] text-slate-400">Balance</div>
              <div className="mt-0.5 text-sm font-semibold text-slate-100">
                {account ? `$${account.balance.toFixed(2)}` : "—"}
              </div>
            </div>
            <div className="rounded-xl border border-slate-800/80 bg-slate-950/70 p-2.5">
              <div className="text-[10px] text-slate-400">Equity</div>
              <div className="mt-0.5 text-sm font-semibold text-slate-100">
                {account ? `$${account.equity.toFixed(2)}` : "—"}
              </div>
            </div>
            <div className="rounded-xl border border-slate-800/80 bg-slate-950/70 p-2.5">
              <div className="text-[10px] text-slate-400">Floating P&amp;L</div>
              <div
                className={
                  "mt-0.5 text-sm font-semibold " +
                  (!account
                    ? "text-slate-300"
                    : account.floatingPnl >= 0
                      ? "text-emerald-400"
                      : "text-rose-400")
                }
              >
                {account ? `${account.floatingPnl >= 0 ? "+" : ""}$${account.floatingPnl.toFixed(2)}` : "—"}
              </div>
            </div>
            <div className="rounded-xl border border-slate-800/80 bg-slate-950/70 p-2.5">
              <div className="text-[10px] text-slate-400">Free Margin</div>
              <div className="mt-0.5 text-sm font-semibold text-slate-100">
                {account ? `$${account.freeMargin.toFixed(2)}` : "—"}
              </div>
            </div>
            <div className="col-span-2 rounded-xl border border-slate-800/80 bg-slate-950/70 p-2.5 sm:col-span-1">
              <div className="text-[10px] text-slate-400">Session Net</div>
              <div
                className={
                  "mt-0.5 text-sm font-semibold " +
                  (sessionNetUsd >= 0 ? "text-emerald-400" : "text-rose-400")
                }
              >
                {sessionNetUsd >= 0 ? "+" : ""}${sessionNetUsd.toFixed(2)}
              </div>
            </div>
          </div>
        </section>

        {/* Global Risk Governor & Circuit Breakers */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-1">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Hard Risk Invariants &amp; Global Governor
            </h2>
            <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300">
              Zero Martingale · Constant Cash Risk · Min Buffer max(1.5×ATR15, 4×Spread)
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
            <label className="block rounded-lg border border-slate-800 bg-slate-950 p-2">
              <span className="block text-[10px] text-slate-400">Manual Risk ($)</span>
              <input
                type="number"
                step="0.1"
                min="0.1"
                max="25"
                value={riskConfig.defaultRiskUsd}
                onChange={(e) =>
                  setRiskConfig((c) => ({
                    ...c,
                    defaultRiskUsd: clampNum(Number(e.target.value), 0.1, 25),
                  }))
                }
                className="mt-1 w-full bg-transparent text-xs font-semibold text-slate-100 focus:outline-none"
              />
            </label>

            <label className="block rounded-lg border border-slate-800 bg-slate-950 p-2">
              <span className="block text-[10px] text-slate-400">Manual R:R</span>
              <input
                type="number"
                step="0.1"
                min="1.0"
                max="8.0"
                value={riskConfig.manualRewardToRisk}
                onChange={(e) =>
                  setRiskConfig((c) => ({
                    ...c,
                    manualRewardToRisk: clampNum(Number(e.target.value), 1.0, 8.0),
                  }))
                }
                className="mt-1 w-full bg-transparent text-xs font-semibold text-slate-100 focus:outline-none"
              />
            </label>

            <label className="block rounded-lg border border-slate-800 bg-slate-950 p-2">
              <span className="block text-[10px] text-slate-400">Max Open Pos</span>
              <input
                type="number"
                step="1"
                min="1"
                max="10"
                value={riskConfig.maxOpenPositions}
                onChange={(e) =>
                  setRiskConfig((c) => ({
                    ...c,
                    maxOpenPositions: Math.round(clampNum(Number(e.target.value), 1, 10)),
                  }))
                }
                className="mt-1 w-full bg-transparent text-xs font-semibold text-slate-100 focus:outline-none"
              />
            </label>

            <label className="block rounded-lg border border-slate-800 bg-slate-950 p-2">
              <span className="block text-[10px] text-slate-400">Cooldown (ms)</span>
              <input
                type="number"
                step="500"
                min="500"
                max="60000"
                value={riskConfig.globalCooldownMs}
                onChange={(e) =>
                  setRiskConfig((c) => ({
                    ...c,
                    globalCooldownMs: Math.round(clampNum(Number(e.target.value), 500, 60000)),
                  }))
                }
                className="mt-1 w-full bg-transparent text-xs font-semibold text-slate-100 focus:outline-none"
              />
            </label>

            <label className="block rounded-lg border border-slate-800 bg-slate-950 p-2">
              <span className="block text-[10px] text-slate-400">Session SL ($)</span>
              <input
                type="number"
                step="0.5"
                min="0.5"
                max="200"
                value={riskConfig.sessionStopLossUsd}
                onChange={(e) =>
                  setRiskConfig((c) => ({
                    ...c,
                    sessionStopLossUsd: clampNum(Number(e.target.value), 0.5, 200),
                  }))
                }
                className="mt-1 w-full bg-transparent text-xs font-semibold text-rose-300 focus:outline-none"
              />
            </label>

            <label className="block rounded-lg border border-slate-800 bg-slate-950 p-2">
              <span className="block text-[10px] text-slate-400">Session TP ($)</span>
              <input
                type="number"
                step="0.5"
                min="0.5"
                max="500"
                value={riskConfig.sessionTakeProfitUsd}
                onChange={(e) =>
                  setRiskConfig((c) => ({
                    ...c,
                    sessionTakeProfitUsd: clampNum(Number(e.target.value), 0.5, 500),
                  }))
                }
                className="mt-1 w-full bg-transparent text-xs font-semibold text-emerald-300 focus:outline-none"
              />
            </label>
          </div>
        </section>

        {/* Pluggable Strategy Lab + In-App + Add Strategy Engine */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-3">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
                Quantitative Strategy Lab ({allStrategies.filter((s) => s.enabled).length}/{allStrategies.length} Active)
              </h2>
              <p className="text-[11px] text-slate-400">
                First-principles Jump-Diffusion &amp; GBM Variance engines + live composable strategy DSL.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={openNewStrategyDrawer}
                className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 shadow hover:bg-emerald-400"
              >
                + Add Strategy
              </button>
              <button
                type="button"
                onClick={handleExportStrategiesJson}
                className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-[11px] text-slate-300 hover:border-slate-500"
              >
                Import / Export JSON
              </button>
            </div>
          </div>

          {/* Custom Strategy Builder Drawer */}
          {builderOpen ? (
            <form
              onSubmit={handleSaveDraftStrategy}
              className="mb-4 space-y-3 rounded-xl border border-emerald-500/40 bg-slate-950 p-3.5"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-emerald-300">
                  {editingCustomId ? "Edit Custom Quantitative Strategy" : "Create Live Custom Strategy (+ Add Strategy)"}
                </h3>
                <button
                  type="button"
                  onClick={() => setBuilderOpen(false)}
                  className="text-xs text-slate-400 hover:text-slate-200"
                >
                  Close ✕
                </button>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <label className="block">
                  <span className="text-[11px] text-slate-300">Strategy Name</span>
                  <input
                    type="text"
                    required
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
                  />
                </label>

                <label className="block">
                  <span className="text-[11px] text-slate-300">Optional Tagline</span>
                  <input
                    type="text"
                    value={draftTagline}
                    onChange={(e) => setDraftTagline(e.target.value)}
                    placeholder="Auto-generated from primitive + R:R if blank"
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
                  />
                </label>
              </div>

              <div>
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1">
                  <span className="text-[11px] text-slate-300">
                    Target Universe ({draftSymbols.length}/10 selected)
                  </span>
                  <div className="flex gap-1 text-[10px]">
                    <button
                      type="button"
                      onClick={() =>
                        setDraftSymbols(MT5_UNIVERSE.filter((u) => u.family === "jump").map((u) => u.symbol))
                      }
                      className="rounded border border-slate-700 px-1.5 py-0.5 text-slate-300 hover:border-slate-500"
                    >
                      All Jump
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDraftSymbols(MT5_UNIVERSE.filter((u) => u.family === "vol1s").map((u) => u.symbol))
                      }
                      className="rounded border border-slate-700 px-1.5 py-0.5 text-slate-300 hover:border-slate-500"
                    >
                      All Vol (1s)
                    </button>
                    <button
                      type="button"
                      onClick={() => setDraftSymbols([...MT5_SYMBOLS])}
                      className="rounded border border-slate-700 px-1.5 py-0.5 text-slate-300 hover:border-slate-500"
                    >
                      All 10
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-5">
                  {MT5_UNIVERSE.map((u) => {
                    const active = draftSymbols.includes(u.symbol);
                    return (
                      <button
                        key={u.symbol}
                        type="button"
                        onClick={() =>
                          setDraftSymbols((prev) =>
                            prev.includes(u.symbol)
                              ? prev.length > 1
                                ? prev.filter((s) => s !== u.symbol)
                                : prev
                              : [...prev, u.symbol]
                          )
                        }
                        className={
                          "rounded-lg border px-2 py-1 text-[11px] font-medium transition " +
                          (active
                            ? "border-emerald-400 bg-emerald-500/15 text-emerald-200"
                            : "border-slate-800 bg-slate-900 text-slate-400")
                        }
                      >
                        {u.shortLabel}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <label className="block">
                  <span className="text-[11px] text-slate-300">Quantitative Trigger Primitive</span>
                  <select
                    value={draftPrimitive}
                    onChange={(e) => {
                      const nextPrim = e.target.value as CustomTriggerPrimitive;
                      const desc = getPrimitiveDescriptor(nextPrim);
                      setDraftPrimitive(nextPrim);
                      setDraftThreshold(desc.defaultThreshold);
                      setDraftSecondary(desc.defaultSecondary);
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
                  >
                    {TRIGGER_PRIMITIVE_CATALOG.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block">
                  <span className="text-[11px] text-slate-300">Execution Polarity</span>
                  <select
                    value={draftDirection}
                    onChange={(e) => setDraftDirection(e.target.value as CustomDirectionMode)}
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
                  >
                    <option value="continuation">Continuation (With Impulse)</option>
                    <option value="mean_reversion">Mean-Reversion (Fade Shock)</option>
                  </select>
                </label>
              </div>

              <div className="rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 py-1.5 text-[11px] text-slate-300">
                <span className="font-semibold text-emerald-300">Live Tick Formula: </span>
                <code>{activePrimitiveDesc.formulaSummary}</code>
              </div>

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
                <label className="block">
                  <span className="block truncate text-[10px] text-slate-400">
                    {activePrimitiveDesc.thresholdLabel}
                  </span>
                  <input
                    type="number"
                    step={activePrimitiveDesc.step}
                    min={activePrimitiveDesc.minThreshold}
                    max={activePrimitiveDesc.maxThreshold}
                    value={draftThreshold}
                    onChange={(e) => setDraftThreshold(Number(e.target.value))}
                    className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                  />
                </label>

                <label className="block">
                  <span className="block truncate text-[10px] text-slate-400">
                    {activePrimitiveDesc.secondaryLabel}
                  </span>
                  <input
                    type="number"
                    step="0.05"
                    min="0.05"
                    max="10"
                    value={draftSecondary}
                    onChange={(e) => setDraftSecondary(Number(e.target.value))}
                    className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                  />
                </label>

                <label className="block">
                  <span className="block text-[10px] text-slate-400">Risk USD ($)</span>
                  <input
                    type="number"
                    step="0.1"
                    min="0.1"
                    max="25"
                    value={draftRiskUsd}
                    onChange={(e) => setDraftRiskUsd(Number(e.target.value))}
                    className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                  />
                </label>

                <label className="block">
                  <span className="block text-[10px] text-slate-400">SL ATR Mult</span>
                  <input
                    type="number"
                    step="0.1"
                    min="1.5"
                    max="6.0"
                    value={draftSlAtrMult}
                    onChange={(e) => setDraftSlAtrMult(Number(e.target.value))}
                    className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                  />
                </label>

                <label className="block">
                  <span className="block text-[10px] text-slate-400">TP R:R Mult</span>
                  <input
                    type="number"
                    step="0.1"
                    min="0.9"
                    max="8.0"
                    value={draftRewardToRisk}
                    onChange={(e) => setDraftRewardToRisk(Number(e.target.value))}
                    className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                  />
                </label>

                <label className="block">
                  <span className="block text-[10px] text-slate-400">Cooldown (ms)</span>
                  <input
                    type="number"
                    step="500"
                    min="500"
                    max="120000"
                    value={draftCooldownMs}
                    onChange={(e) => setDraftCooldownMs(Number(e.target.value))}
                    className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                  />
                </label>
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setBuilderOpen(false)}
                  className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
                >
                  {editingCustomId ? "Save Changes" : "Compile & Register Strategy"}
                </button>
              </div>
            </form>
          ) : null}

          {/* JSON Import / Export Drawer */}
          {jsonDrawerOpen ? (
            <div className="mb-4 space-y-2 rounded-xl border border-slate-700 bg-slate-950 p-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-200">
                  Custom Strategy Portable JSON (mt5_custom_strategies_v1)
                </span>
                <button
                  type="button"
                  onClick={() => setJsonDrawerOpen(false)}
                  className="text-xs text-slate-400 hover:text-slate-200"
                >
                  Close ✕
                </button>
              </div>
              <textarea
                rows={6}
                value={jsonTextBuffer}
                onChange={(e) => setJsonTextBuffer(e.target.value)}
                className="w-full rounded-lg border border-slate-800 bg-slate-900 p-2 font-mono text-[11px] text-slate-200"
              />
              {jsonFeedback ? <div className="text-[11px] text-emerald-300">{jsonFeedback}</div> : null}
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={handleImportStrategiesJson}
                  className="rounded-lg bg-emerald-500 px-3 py-1 text-xs font-semibold text-slate-950"
                >
                  Import JSON Into Registry
                </button>
              </div>
            </div>
          ) : null}

          {/* Strategy Cards */}
          <div className="space-y-2.5">
            {allStrategies.map((strat) => {
              const stats = strategyStats[strat.id] ?? emptyStrategyStats();
              const expanded = Boolean(expandedStrategyIds[strat.id]);
              return (
                <div
                  key={strat.id}
                  className={
                    "rounded-xl border p-3 transition " +
                    (strat.enabled
                      ? "border-slate-700 bg-slate-950/90"
                      : "border-slate-800/70 bg-slate-950/40 opacity-75")
                  }
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={
                            "rounded px-1.5 py-0.5 text-[9px] font-bold uppercase " +
                            (strat.origin === "builtin"
                              ? "bg-indigo-500/20 text-indigo-300 border border-indigo-500/30"
                              : "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30")
                          }
                        >
                          {strat.origin === "builtin" ? "Flagship R&D" : "Custom DSL"}
                        </span>
                        <h3 className="text-xs font-semibold text-slate-100">{strat.name}</h3>
                      </div>
                      <p className="mt-0.5 text-[11px] text-slate-400">{strat.tagline}</p>
                    </div>

                    <button
                      type="button"
                      onClick={() => toggleStrategyEnabled(strat.id)}
                      className={
                        "rounded-full px-3 py-1 text-[11px] font-bold transition " +
                        (strat.enabled
                          ? "bg-emerald-500 text-slate-950"
                          : "border border-slate-700 bg-slate-900 text-slate-400")
                      }
                    >
                      {strat.enabled ? "ON" : "OFF"}
                    </button>
                  </div>

                  {/* Per-Strategy Live Telemetry Strip */}
                  <div className="mt-2.5 grid grid-cols-4 gap-1.5 rounded-lg border border-slate-800/80 bg-slate-900/60 p-2 text-center text-[10px]">
                    <div>
                      <div className="text-slate-400">Evaluated</div>
                      <div className="font-semibold text-slate-200">{stats.evaluated}</div>
                    </div>
                    <div>
                      <div className="text-slate-400">Fired</div>
                      <div className="font-semibold text-slate-200">{stats.fired}</div>
                    </div>
                    <div>
                      <div className="text-slate-400">W / L</div>
                      <div className="font-semibold text-slate-200">
                        {stats.wins} / {stats.losses}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-400">Realized P&amp;L</div>
                      <div
                        className={
                          "font-semibold " + (stats.realizedPnl >= 0 ? "text-emerald-400" : "text-rose-400")
                        }
                      >
                        {stats.realizedPnl >= 0 ? "+" : ""}${stats.realizedPnl.toFixed(2)}
                      </div>
                    </div>
                  </div>

                  {/* Inline Risk / R:R Controls + Action Buttons */}
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="inline-flex items-center gap-1 rounded border border-slate-800 bg-slate-900 px-2 py-0.5">
                        <span className="text-[10px] text-slate-400">Risk $</span>
                        <input
                          type="number"
                          step="0.1"
                          min="0.1"
                          max="25"
                          value={strat.riskUsd}
                          onChange={(e) => updateStrategyRiskOrRr(strat.id, "riskUsd", Number(e.target.value))}
                          className="w-12 bg-transparent text-xs font-semibold text-slate-100 focus:outline-none"
                        />
                      </label>

                      <label className="inline-flex items-center gap-1 rounded border border-slate-800 bg-slate-900 px-2 py-0.5">
                        <span className="text-[10px] text-slate-400">R:R</span>
                        <input
                          type="number"
                          step="0.1"
                          min="0.9"
                          max="8"
                          value={strat.rewardToRisk}
                          onChange={(e) => updateStrategyRiskOrRr(strat.id, "rewardToRisk", Number(e.target.value))}
                          className="w-12 bg-transparent text-xs font-semibold text-slate-100 focus:outline-none"
                        />
                      </label>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedStrategyIds((prev) => ({ ...prev, [strat.id]: !prev[strat.id] }))
                        }
                        className="rounded border border-slate-700 px-2 py-0.5 text-[10px] text-slate-300 hover:border-slate-500"
                      >
                        {expanded ? "Hide Math Spec" : "Inspect Math & R:R"}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleCloneStrategy(strat)}
                        className="rounded border border-slate-700 px-2 py-0.5 text-[10px] text-slate-300 hover:border-emerald-400"
                      >
                        Clone
                      </button>
                      {strat.origin === "custom" ? (
                        <>
                          <button
                            type="button"
                            onClick={() => handleEditCustomStrategy(strat.id)}
                            className="rounded border border-slate-700 px-2 py-0.5 text-[10px] text-emerald-300 hover:border-emerald-400"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteCustomStrategy(strat.id)}
                            className="rounded border border-rose-500/40 px-2 py-0.5 text-[10px] text-rose-300 hover:bg-rose-500/10"
                          >
                            Delete
                          </button>
                        </>
                      ) : null}
                    </div>
                  </div>

                  {expanded ? (
                    <div className="mt-2.5 space-y-1.5 rounded-lg border border-slate-800 bg-slate-900/50 p-2.5 text-[11px] leading-relaxed text-slate-300">
                      <div>
                        <span className="font-semibold text-emerald-300">Mathematical Edge: </span>
                        {strat.mathThesis}
                      </div>
                      <div>
                        <span className="font-semibold text-sky-300">Regime Filter: </span>
                        {strat.regimeFilter}
                      </div>
                      <div>
                        <span className="font-semibold text-amber-300">Invalidation Condition: </span>
                        {strat.invalidationCondition}
                      </div>
                      <div>
                        <span className="font-semibold text-purple-300">R:R Geometry: </span>
                        {strat.rrGeometry}
                      </div>
                      <div className="text-[10px] text-slate-400">
                        Universe ({strat.targetSymbols.length}): {strat.targetSymbols.join(", ")}
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>

        {/* 10-Symbol Live CFD Microstructure Matrix + Manual One-Tap Quick-Fire */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-3">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
                10-Symbol Synthetic CFD Matrix &amp; Quick-Fire Brackets
              </h2>
              <p className="text-[11px] text-slate-400">
                One-tap BUY/SELL dispatches validated ATR-bracketed market_order (${riskConfig.defaultRiskUsd.toFixed(2)} risk, {riskConfig.manualRewardToRisk}R).
              </p>
            </div>

            <div className="flex gap-1 text-[11px]">
              {(["all", "jump", "vol1s"] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setUniverseFilter(tab)}
                  className={
                    "rounded-lg px-2.5 py-1 font-medium " +
                    (universeFilter === tab
                      ? "bg-slate-800 text-slate-100"
                      : "text-slate-400 hover:text-slate-200")
                  }
                >
                  {tab === "all" ? "All (10)" : tab === "jump" ? "Jump (5)" : "Vol 1s (5)"}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {filteredUniverse.map((meta) => {
              const ctx = contexts[meta.symbol];
              const warmPct = ctx ? Math.min(100, Math.round((ctx.samples / MT5_MIN_WARM_TICKS) * 100)) : 0;
              return (
                <div
                  key={meta.symbol}
                  className="rounded-xl border border-slate-800 bg-slate-950/85 p-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-semibold text-slate-100">{meta.symbol}</span>
                        <span
                          className={
                            "rounded px-1.5 py-0.5 text-[9px] font-medium " +
                            (ctx?.ready
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-slate-800 text-slate-400")
                          }
                        >
                          {ctx?.ready ? "WARM" : `${warmPct}%`}
                        </span>
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-slate-300">
                        {ctx
                          ? `Bid ${ctx.bid.toFixed(ctx.digits)} · Ask ${ctx.ask.toFixed(ctx.digits)} · Sprd ${ctx.spread.toFixed(ctx.digits)}`
                          : "Awaiting live bridge tick…"}
                      </div>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={!ctx}
                        onClick={() =>
                          dispatchValidatedOrder({
                            strategyId: "manual_quick_fire",
                            strategyName: "Manual Operator Bracket",
                            symbol: meta.symbol,
                            side: "buy",
                            riskUsd: riskConfig.defaultRiskUsd,
                            slAtrMult: riskConfig.manualSlAtrMult,
                            rewardToRisk: riskConfig.manualRewardToRisk,
                            reason: `Manual Quick-Fire BUY (${riskConfig.manualSlAtrMult}x ATR SL, ${riskConfig.manualRewardToRisk}R TP)`,
                            bypassAutoLocks: true,
                          })
                        }
                        className="rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-500 disabled:opacity-40"
                      >
                        BUY
                      </button>
                      <button
                        type="button"
                        disabled={!ctx}
                        onClick={() =>
                          dispatchValidatedOrder({
                            strategyId: "manual_quick_fire",
                            strategyName: "Manual Operator Bracket",
                            symbol: meta.symbol,
                            side: "sell",
                            riskUsd: riskConfig.defaultRiskUsd,
                            slAtrMult: riskConfig.manualSlAtrMult,
                            rewardToRisk: riskConfig.manualRewardToRisk,
                            reason: `Manual Quick-Fire SELL (${riskConfig.manualSlAtrMult}x ATR SL, ${riskConfig.manualRewardToRisk}R TP)`,
                            bypassAutoLocks: true,
                          })
                        }
                        className="rounded-lg bg-rose-600 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-rose-500 disabled:opacity-40"
                      >
                        SELL
                      </button>
                    </div>
                  </div>

                  {ctx ? (
                    <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 border-t border-slate-800/80 pt-1.5 font-mono text-[10px] text-slate-400">
                      <span>ATR15 {ctx.atr15.toFixed(ctx.digits)}</span>
                      <span>Sqz {ctx.priorCompressionRatio.toFixed(2)}x</span>
                      <span>SprdR {ctx.spreadRatio.toFixed(2)}x</span>
                      {meta.family === "jump" ? (
                        <span>
                          Shock {ctx.ticksSinceShock !== null ? `t+${ctx.ticksSinceShock}` : "calm"} · H {ctx.hurstProxy.toFixed(2)}
                        </span>
                      ) : (
                        <span>
                          Imp4 {ctx.impulse4VsPriorAtr.toFixed(2)}x · Eff4 {(ctx.efficiency4 * 100).toFixed(0)}%
                        </span>
                      )}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>

        {/* Active Open MT5 Positions */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-3">
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-200">
            Active Open MT5 Tickets ({positions.length})
          </h2>

          {positions.length === 0 ? (
            <p className="text-xs text-slate-400">Flat — zero open positions on MT5 bridge.</p>
          ) : (
            <div className="space-y-2">
              {positions.map((pos) => {
                const digits = mt5SymbolMeta(pos.symbol).defaultDigits;
                return (
                  <div
                    key={pos.ticket}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950 p-2.5 text-xs"
                  >
                    <div>
                      <div className="flex items-center gap-1.5 font-semibold">
                        <span
                          className={
                            "rounded px-1.5 py-0.5 text-[10px] uppercase " +
                            (pos.side === "buy"
                              ? "bg-emerald-500/20 text-emerald-300"
                              : "bg-rose-500/20 text-rose-300")
                          }
                        >
                          {pos.side}
                        </span>
                        <span>{pos.symbol}</span>
                        <span className="text-[11px] text-slate-400">#{pos.ticket}</span>
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-slate-400">
                        Lots {pos.volume} · Open {pos.openPrice.toFixed(digits)} → {pos.currentPrice.toFixed(digits)} · SL{" "}
                        {pos.stopLoss ?? "—"} / TP {pos.takeProfit ?? "—"}
                      </div>
                    </div>
                    <div
                      className={
                        "font-mono text-sm font-bold " +
                        (pos.profit >= 0 ? "text-emerald-400" : "text-rose-400")
                      }
                    >
                      {pos.profit >= 0 ? "+" : ""}${pos.profit.toFixed(2)}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Trade & Signal Audit Log + CSV Export */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
              Execution &amp; Signal Audit Log ({auditLogs.length})
            </h2>
            <button
              type="button"
              disabled={auditLogs.length === 0}
              onClick={handleDownloadAuditCsv}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:border-emerald-400 disabled:opacity-40"
            >
              Export CSV
            </button>
          </div>

          {auditLogs.length === 0 ? (
            <p className="text-xs text-slate-400">No signals or order frames recorded in this session yet.</p>
          ) : (
            <div className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
              {auditLogs.slice(0, 60).map((entry) => (
                <div
                  key={entry.id}
                  className="rounded-lg border border-slate-800/80 bg-slate-950/80 px-2.5 py-1.5 text-[11px]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="font-semibold text-slate-200">
                      [{entry.kind}] {entry.symbol} {entry.side !== "-" ? entry.side.toUpperCase() : ""}
                    </span>
                    <span className="font-mono text-[10px] text-slate-500">
                      {entry.timestampIso.slice(11, 19)}
                    </span>
                  </div>
                  <div className="mt-0.5 text-slate-400">{entry.detail}</div>
                </div>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
