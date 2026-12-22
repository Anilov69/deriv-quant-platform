import {
  assess,
  entryRule,
  eligiblePrice,
  type EntryRule,
  type OrderOrigin,
  betterQuote,
  quoteBatch,
  scanStats,
  recordPrice,
  pc,
  money,
  amount,
  checkTerms,
  evidence,
  follow,
  lossCheck,
  MIN_WINDOWS,
  QUOTE_LIFE,
  type Evidence,
  type Result,
  type Trial,
} from "@/utils/quantCheck";
import QuantReview, {
  ReviewQuote,
  ScanSummary,
} from "@/components/QuantReview";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import type {
  Account,
  ContractOffer,
  DerivSession,
  Quote,
  QuoteRequest,
  Tick,
} from "@/deriv";
import { DerivError, isRateLimit } from "@/deriv";
import QuantRegimeScanner from "@/components/QuantRegimeScanner";
import type { QuantScannerRow } from "@/components/QuantRegimeScanner";
import QuantStochasticCone from "@/components/QuantStochasticCone";
import type { StochasticConeInput } from "@/components/QuantStochasticCone";
import SessionAdvisorModal from "@/components/SessionAdvisorModal";
import type {
  SessionAdvisorMode,
  SessionAdvisorState,
} from "@/components/SessionAdvisorModal";
import {
  QUANT_BUFFER_SIZE,
  QUANT_CAPTURE_CEILING,
  QUANT_CAPTURE_FLOOR,
  QUANT_COOLDOWN_MS,
  QUANT_DEFAULT_CAPTURE_PCT,
  QUANT_DEFAULT_MIN_EV,
  QUANT_HORIZON_MODES,
  QUANT_INTERLEAVED_SYMBOLS,
  QUANT_JD_TARGET_SHARE,
  QUANT_MAX_EV_FLOOR,
  QUANT_MAX_STAKE,
  QUANT_MIN_EV_FLOOR,
  QUANT_MIN_STAKE,
  QUANT_STAGGER_MS,
  QUANT_SYMBOLS,
  QUANT_TRAILING_ARM_PCT,
  QUANT_UNIVERSE,
  bayesianShrunkVolatility,
  bipowerVolatility,
  buildMultiHorizonCandidates,
  buildQuantTradePlan,
  clamp,
  classifyQuantRegime,
  computeQuantFeatures,
  edgeDriftBreaker,
  extractQuantCapabilities,
  formatQuantDuration,
  mertonJumpHazard,
  quantAutoStopLoss,
  quantAutoTakeProfit,
  quantFamily,
  quantQuoteMetrics,
  rankDualPoolCandidates,
  round2,
  shouldHarvest,
  sizeQuantStake,
} from "@/utils/quantEngineMath";
import type {
  QuantCapabilities,
  QuantContractKind,
  QuantDurationUnit,
  QuantHorizonMode,
  QuantRegimeId,
  QuantRegimeSignal,
  QuantTradePlan,
} from "@/utils/quantEngineMath";

interface Props {
  sessionRef: { readonly current: DerivSession | null };
  connected: boolean;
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

type ExitMode = "pending" | "early";

interface QuantPosition {
  entry: EntryRule | "demoTest";
  id: number;
  symbol: string;
  regime: QuantRegimeId;
  regimeLabel: string;
  contract: QuantContractKind;
  direction: -1 | 0 | 1;
  duration: number;
  unit: QuantDurationUnit;
  entrySpot: number;
  barrier: string | null;
  barrier2: string | null;
  barrierOffset: number;
  pipSize: number;
  sigmaRealized: number;
  sigmaImplied: number | null;
  stake: number;
  buyPrice: number;
  payout: number;
  pRealized: number;
  pImplied: number;
  posterior: number;
  evPct: number;
  evPerSec: number | null;
  openedAt: number;
  ticksObserved: number;
  bidPrice: number;
  bidHistory: number[];
  unrealized: number;
  isValidToSell: boolean;
  isSold: boolean;
  exitMode: ExitMode;
  sellInFlight: boolean;
  sellAttempts: number;
  sellBlocked: boolean;
  sellAcknowledged: boolean;
  watchId: string;
  status: string;
  profit: number | null;
  remainingTicks: number;
  remainingSeconds: number;
  peakBidProfit: number;
}

interface QuantQuoteSnapshot {
  rule: EntryRule;
  strictP: number;
  strictEv: number;
  evidence: Evidence;
  raw: number;
  modelEv: number;
  key: string;
  plan: QuantTradePlan;
  quote: Quote;
  pRealized: number;
  pImplied: number;
  evPct: number;
  evPerSec: number;
  sigmaImplied: number | null;
  fetchedAt: number;
  stake: number;
}

interface QuantAuditRow {
  entry: EntryRule | "demoTest";
  at: string;
  symbol: string;
  regime: string;
  contract: QuantContractKind;
  pRealized: number;
  pImplied: number;
  evPct: number;
  stake: number;
  exitMode: "EARLY SELL" | "EXPIRY";
  net: number;
  won: boolean;
}

interface ConfirmIntent {
  kind: "arm" | "execute";
  symbol?: string;
  key?: string;
  ask?: number;
  payout?: number;
}

interface SeedBuffer {
  token: number;
  ticks: Tick[];
}

function emptyRow(market: (typeof QUANT_UNIVERSE)[number]): QuantScannerRow {
  return {
    symbol: market.symbol,
    family: market.family,
    watched: true,
    samples: 0,
    ready: false,
    spot: null,
    atrRatio: null,
    efficiency30: null,
    hurst: null,
    ticksSinceJump: null,
    regime: null,
    regimeLabel: "",
    posterior: null,
    contract: null,
    direction: 0,
    duration: null,
    unit: null,
    barrier: null,
    barrier2: null,
    sigmaRealized: null,
    sigmaImplied: null,
    pRealized: null,
    pImplied: null,
    evPct: null,
    evPerSec: null,
    quoteAgeMs: null,
    historyError: null,
    contractError: null,
    quoteError: null,
  };
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function numeric(value: unknown, fallback = 0): number {
  if (typeof value === "number")
    return Number.isFinite(value) ? value : fallback;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

function boolish(value: unknown): boolean {
  return value === true || value === 1 || value === "1" || value === "true";
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

interface ContractFrame {
  id: number;
  buyPrice: number;
  payout: number;
  bidPrice: number;
  sellPrice: number | null;
  isValidToSell: boolean;
  isSold: boolean;
  profit: number | null;
  status: string;
  dateExpiry: number | null;
  tickCount: number | null;
  currentTick: number | null;
}

function parseContractFrame(raw: unknown): ContractFrame | null {
  const outer = recordOf(raw);
  if (!outer) return null;
  const source = recordOf(outer.proposal_open_contract) ?? outer;
  const id = Math.trunc(numeric(source.contract_id));
  if (id <= 0) return null;
  const status = textOf(source.status).toLowerCase();
  const isSold =
    boolish(source.is_sold) ||
    boolish(source.sold) ||
    status === "sold" ||
    status === "won" ||
    status === "lost";
  const profitRaw = source.profit ?? source.sell_profit;
  const profit =
    typeof profitRaw === "number" && Number.isFinite(profitRaw)
      ? profitRaw
      : typeof profitRaw === "string" &&
          profitRaw.trim() !== "" &&
          Number.isFinite(Number(profitRaw))
        ? Number(profitRaw)
        : null;
  const sellRaw =
    numeric(source.sell_price, -1) >= 0
      ? numeric(source.sell_price, -1)
      : numeric(source.sold_for, -1);
  const expiryRaw = numeric(source.date_expiry, 0);
  const tickCountRaw = numeric(source.tick_count, 0);
  const tickStreamRaw = Array.isArray(source.tick_stream)
    ? source.tick_stream.length
    : numeric(source.current_spot_Index, 0);
  return {
    id,
    buyPrice: numeric(source.buy_price),
    payout: numeric(source.payout),
    bidPrice: numeric(source.bid_price),
    sellPrice: sellRaw >= 0 ? sellRaw : null,
    isValidToSell: boolish(source.is_valid_to_sell) && !isSold,
    isSold,
    profit,
    status,
    dateExpiry: expiryRaw > 0 ? expiryRaw : null,
    tickCount: tickCountRaw > 0 ? tickCountRaw : null,
    currentTick: tickStreamRaw > 0 ? tickStreamRaw : null,
  };
}

function mergeHistory(
  existing: readonly Tick[],
  incoming: readonly Tick[],
): Tick[] {
  const byEpoch = new Map<number, Tick>();
  const withoutEpoch: Tick[] = [];
  for (const tick of [...existing, ...incoming]) {
    if (!Number.isFinite(tick.quote) || tick.quote <= 0) continue;
    if (Number.isFinite(tick.epoch) && tick.epoch > 0)
      byEpoch.set(tick.epoch, tick);
    else withoutEpoch.push(tick);
  }
  return [...byEpoch.values()]
    .sort((left, right) => left.epoch - right.epoch)
    .concat(withoutEpoch)
    .slice(-QUANT_BUFFER_SIZE);
}

function horizonTimeoutMs(duration: number, unit: QuantDurationUnit): number {
  const raw =
    unit === "t"
      ? Math.max(90_000, duration * 2_500 + 45_000)
      : unit === "s"
        ? duration * 1_000 + 45_000
        : duration * 60_000 + 45_000;
  return Math.max(90_000, raw);
}
// A rejected quote must never inherit the probability of a different payoff.
async function requestPlanProposal(
  session: DerivSession,
  plan: QuantTradePlan,
  stake: number,
  currency: string,
  spotOnly: Set<string>,
) {
  if (!checkTerms(plan) || stake < (plan.minStake ?? QUANT_MIN_STAKE))
    throw Error("Unsupported payoff or stake below minimum");
  if (plan.hlBarrier && spotOnly.has(plan.symbol))
    throw Error(
      "Higher/lower unavailable. Waiting for a separately priced spot contract.",
    );
  const request: QuoteRequest = {
    symbol: plan.symbol,
    contract: plan.contract,
    stake,
    currency,
    duration: plan.duration,
    durationUnit: plan.unit,
    ...(plan.barrier ? { barrier: plan.barrier } : {}),
    ...(plan.barrier2 ? { barrier2: plan.barrier2 } : {}),
  };
  try {
    const q = await session.quote(request);
    if (
      q.ask !== stake ||
      !q.id ||
      !Number.isFinite(q.payout) ||
      q.payout <= stake
    )
      throw Error("Price or stake mismatch");
    return q;
  } catch (e) {
    if (plan.hlBarrier && /barrier|not allowed/i.test(describeError(e)))
      spotOnly.add(plan.symbol);
    throw e;
  }
}
function checkedQuote(
  plan: QuantTradePlan,
  quote: Quote,
  ticks: Tick[],
  stress: number,
  rule: EntryRule,
): QuantQuoteSnapshot {
  const e = evidence(plan, ticks),
    v = assess(plan, quote, e, stress, rule);
  const m = quantQuoteMetrics(quote, v.p, plan);
  return {
    plan,
    quote,
    key: plan.key,
    evidence: e,
    raw: v.raw,
    modelEv: v.modelEv,
    rule,
    strictP: v.strictP,
    strictEv: v.strictEv,
    pRealized: v.p,
    pImplied: v.breakEven,
    evPct: v.ev,
    evPerSec: m.evPerSec ?? v.ev / 10,
    sigmaImplied: m.sigmaImplied ?? null,
    fetchedAt: Date.now(),
    stake: quote.ask,
  };
}

function describeError(error: unknown): string {
  if (error instanceof DerivError) return error.message;
  if (error instanceof Error) return error.message;
  return "Unknown broker error";
}

function isAmbiguousPurchase(error: unknown): boolean {
  if (!(error instanceof DerivError)) return true;
  return ["Timeout", "Socket", "Closed", "NoContract"].includes(error.code);
}

function isBenignClosedPositionError(detail: string): boolean {
  return /not found among your open positions|already sold|contract.*expired|resale.*not offered/i.test(
    detail,
  );
}

function csvCell(value: string | number): string {
  const text = String(value);
  return '"' + text.replace(/"/g, '""') + '"';
}

function Modal({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}): ReactElement | null {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className="w-full max-w-lg rounded-lg border border-line bg-panel p-4 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <h3 className="text-sm font-semibold text-slate-100">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-line px-2 py-1 text-[10px] text-muted hover:text-slate-100"
          >
            Close
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function Stat({
  label,
  value,
  tone,
}: {
  label: string;
  value: ReactNode;
  tone?: string;
}): ReactElement {
  return (
    <div className="min-w-0 rounded border border-line bg-ink/50 px-2.5 py-2">
      <p className="truncate text-[8px] uppercase tracking-widest text-muted">
        {label}
      </p>
      <p
        className={
          "mt-0.5 truncate font-mono text-[12px] " + (tone ?? "text-slate-100")
        }
      >
        {value}
      </p>
    </div>
  );
}

function useDeskSettings() {
  const [watched, setWatched] = useState<Set<string>>(
    () => new Set(QUANT_SYMBOLS),
  );
  const [horizonMode, setHorizonMode] = useState<QuantHorizonMode>("auto");
  const [maxTrades, setMaxTrades] = useState(8);
  const [stress, setStress] = useState(2);
  const [fields, setFields] = useState(["0.35", "2.10", "3.00"]);
  const [minEv, setMinEv] = useState(QUANT_DEFAULT_MIN_EV);
  const [sizingMode, setSizingMode] = useState<"kelly" | "fixed">("fixed");
  const [earlyExit, setEarlyExit] = useState(false);
  const [capturePct, setCapturePct] = useState(QUANT_DEFAULT_CAPTURE_PCT);
  return {
    watched,
    setWatched,
    horizonMode,
    setHorizonMode,
    maxTrades,
    setMaxTrades,
    stress,
    setStress,
    fields,
    setFields,
    minEv,
    setMinEv,
    sizingMode,
    setSizingMode,
    earlyExit,
    setEarlyExit,
    capturePct,
    setCapturePct,
  };
}

// Keep the user's inputs across sign-in, while separating orders, quotes and results by account.
export default function QuantDeskPage(props: Props) {
  const settings = useDeskSettings();
  return <QuantSession key={props.accountId} {...props} settings={settings} />;
}

function QuantSession({
  settings,
  sessionRef,
  connected,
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
}: Props & { settings: ReturnType<typeof useDeskSettings> }): ReactElement {
  const {
    watched,
    setWatched,
    horizonMode,
    setHorizonMode,
    maxTrades,
    setMaxTrades,
    stress,
    setStress,
    fields,
    setFields,
    minEv,
    setMinEv,
    sizingMode,
    setSizingMode,
    earlyExit,
    setEarlyExit,
    capturePct,
    setCapturePct,
  } = settings;
  const aliveRef = useRef(true);
  const sessionLiveRef = useRef<DerivSession | null>(null);
  const connectedRef = useRef(connected);
  const accountIdRef = useRef(accountId);
  const accountKindRef = useRef(accountKind);
  const balanceRef = useRef(balance);
  const currencyRef = useRef(currency);
  const watchedRef = useRef<Set<string>>(new Set(QUANT_SYMBOLS));
  const horizonModeRef = useRef<QuantHorizonMode>("auto");
  const minEvRef = useRef(QUANT_DEFAULT_MIN_EV);
  const sizingModeRef = useRef<"kelly" | "fixed">("fixed");
  const fixedStakeRef = useRef(QUANT_MIN_STAKE);
  const earlyExitRef = useRef(false);
  const captureRef = useRef(QUANT_DEFAULT_CAPTURE_PCT);
  const stopLossRef = useRef(quantAutoStopLoss());
  const takeProfitRef = useRef(quantAutoTakeProfit());
  const armedRef = useRef(false);
  const pausedRef = useRef(false);
  const hardLockedRef = useRef(false);
  const coolingRef = useRef(false);
  const received = useRef(new Map<string, number>());
  const archive = useRef(new Map<string, Tick[]>());
  const trials = useRef(new Map<string, Trial>());
  const [paper, setPaper] = useState<Result[]>([]);
  const [gaps, setGaps] = useState(0);

  const [demoModel, setDemoModel] = useState(false);
  const rule = entryRule(accountKind, connected && demoModel);
  const config = useRef({ maxTrades, stress, rule, error: "" });
  const version = useRef(0);
  const stats = useRef(scanStats());
  const nextCandidate = useRef(new Map<string, number>());
  const retryAfter = useRef(new Map<string, number>());
  const activity = useRef(0);
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    const ticker = setInterval(() => setClock(Date.now()), 1000);
    const pause = () => {
      if (document.hidden && accountKindRef.current === "real") {
        activity.current++;
        setConfirmIntent(null);
        setConfirmChecked(false);
        armedRef.current = false;
        setArmed(false);
        if (!hardLockedRef.current)
          setPhase(
            "Auto Trade paused while hidden. Open contracts still settle.",
          );
      }
    };
    document.addEventListener("visibilitychange", pause);
    return () => {
      clearInterval(ticker);
      document.removeEventListener("visibilitychange", pause);
    };
  }, []);
  const execRef = useRef(false);
  const activeRef = useRef<QuantPosition | null>(null);
  const activeIdsRef = useRef<Set<number>>(new Set());
  const auditRef = useRef<QuantAuditRow[]>([]);
  const pnlRef = useRef(0);
  const winsRef = useRef(0);
  const lossesRef = useRef(0);
  const historiesRef = useRef<Map<string, Tick[]>>(new Map());
  const featuresRef = useRef(
    new Map<string, ReturnType<typeof computeQuantFeatures>>(),
  );
  const signalsRef = useRef(new Map<string, QuantRegimeSignal>());
  const candidatePlansRef = useRef(new Map<string, QuantTradePlan[]>());
  const plansRef = useRef(new Map<string, QuantTradePlan>());
  const capabilitiesRef = useRef(new Map<string, QuantCapabilities>());
  const capabilityLoadingRef = useRef(new Set<string>());
  const quotesRef = useRef(new Map<string, QuantQuoteSnapshot>());
  const lastQuoteAttemptRef = useRef(new Map<string, number>());
  const historyErrorsRef = useRef(new Map<string, string>());
  const contractErrorsRef = useRef(new Map<string, string>());
  const quoteErrorsRef = useRef(new Map<string, string>());
  const streamsRef = useRef(new Map<string, string>());
  const activeStreamsRef = useRef(new Set<string>());
  const pendingSubsRef = useRef(new Map<string, number>());
  const seedBuffersRef = useRef(new Map<string, SeedBuffer>());
  const staggerTimersRef = useRef<number[]>([]);
  const streamTokenRef = useRef(0);
  const streamGenerationRef = useRef(0);
  const watchIdsRef = useRef(new Map<number, string>());
  const finalizingRef = useRef(new Set<number>());
  const settleTimerRef = useRef<number | null>(null);
  const cooldownTimerRef = useRef<number | null>(null);
  const confirmAccountRef = useRef("");
  const quoteBusyRef = useRef(false);
  const quoteCursorRef = useRef(0);
  const jdRoundsRef = useRef(0);
  const volRoundsRef = useRef(0);
  const lastScanWindowStartRef = useRef(0);
  const spotOnlyCallPutRef = useRef<Set<string>>(new Set());
  const requestQuoteRef = useRef<(symbol: string) => void>(() => undefined);
  const maybeAutoRef = useRef<() => void>(() => undefined);
  const tickHandlerRef = useRef<(symbol: string, tick: Tick) => void>(
    () => undefined,
  );
  const contractHandlerRef = useRef<(payload: unknown) => void>(
    () => undefined,
  );
  const previousAccountRef = useRef(accountId);
  const previousConnectedRef = useRef(connected);

  const [rows, setRows] = useState<QuantScannerRow[]>(() =>
    QUANT_UNIVERSE.map(emptyRow),
  );
  const [focusedSymbol, setFocusedSymbol] = useState<string>("JD75");

  const [active, setActive] = useState<QuantPosition | null>(null);
  const [audit, setAudit] = useState<QuantAuditRow[]>([]);
  const [pnl, setPnl] = useState(0);
  const [wins, setWins] = useState(0);
  const [losses, setLosses] = useState(0);
  const [jdRounds, setJdRounds] = useState(0);
  const [volRounds, setVolRounds] = useState(0);

  const [armed, setArmed] = useState(false);
  const [paused, setPaused] = useState(false);
  const [hardLocked, setHardLocked] = useState(false);
  const [cooling, setCooling] = useState(false);
  const [phase, setPhase] = useState(
    "Scanning only. Review the price check or let the forward test run.",
  );
  const [quoteScanning, setQuoteScanning] = useState(false);
  const [executingSymbol, setExecutingSymbol] = useState<string | null>(null);
  const [confirmIntent, setConfirmIntent] = useState<ConfirmIntent | null>(
    null,
  );
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [base, loss, target] = fields.map(amount);
  const fixedStake =
    base >= QUANT_MIN_STAKE && base <= QUANT_MAX_STAKE ? base : QUANT_MIN_STAKE;
  const stopLoss = loss,
    takeProfit = target;
  const fieldError =
    base < 0.35 || base > 1.5
      ? "Stake must be $0.35 to $1.50."
      : loss < base || loss > 100
        ? "Stop loss must cover a stake and be at most $100."
        : target < 0.05 || target > 100
          ? "Take profit must be $0.05 to $100."
          : connected && (accountKind === "unknown" || currency !== "USD")
            ? "Use a connected USD account."
            : "";
  config.current = { maxTrades, stress, rule, error: fieldError };
  function invalidate() {
    stats.current = scanStats();
    nextCandidate.current.clear();
    quoteErrorsRef.current.clear();
    version.current++;
    quotesRef.current.clear();
    lastQuoteAttemptRef.current.clear();
    setRows((prev) =>
      prev.map((r) => ({
        ...r,
        evPct: null,
        evPerSec: null,
        pImplied: null,
        quoteAgeMs: null,
      })),
    );
  }
  function updateField(i: number, v: string) {
    setFields((prev) => prev.map((a, j) => (i === j ? v : a)));
    if (i === 0) invalidate();
  }
  const [advisor, setAdvisor] = useState<SessionAdvisorState | null>(null);

  // Synchronously mirror all interactive UI state into refs so WebSocket handlers never read stale closures.
  connectedRef.current = connected;
  accountIdRef.current = accountId;
  accountKindRef.current = accountKind;
  balanceRef.current = balance;
  currencyRef.current = currency;
  watchedRef.current = watched;
  horizonModeRef.current = horizonMode;
  minEvRef.current = clamp(minEv, QUANT_MIN_EV_FLOOR, QUANT_MAX_EV_FLOOR);
  sizingModeRef.current = sizingMode;
  fixedStakeRef.current = Math.max(QUANT_MIN_STAKE, fixedStake);
  earlyExitRef.current = earlyExit;
  captureRef.current = clamp(
    capturePct,
    QUANT_CAPTURE_FLOOR,
    QUANT_CAPTURE_CEILING,
  );
  stopLossRef.current = Math.max(QUANT_MIN_STAKE, stopLoss);
  takeProfitRef.current = Math.max(0.05, takeProfit);
  armedRef.current = armed;
  pausedRef.current = paused;
  hardLockedRef.current = hardLocked;
  coolingRef.current = cooling;

  const publishRows = useCallback(() => {
    const now = Date.now();
    const next = QUANT_UNIVERSE.map((market) => {
      const base = emptyRow(market);
      const features = featuresRef.current.get(market.symbol);
      const signal = signalsRef.current.get(market.symbol);
      const plan = plansRef.current.get(market.symbol);
      const snapshot = quotesRef.current.get(market.symbol);
      const fresh =
        plan &&
        snapshot &&
        snapshot.key === plan.key &&
        now - snapshot.fetchedAt <= QUOTE_LIFE
          ? snapshot
          : null;
      const history = historiesRef.current.get(market.symbol) ?? [];
      const prices = history.map((t) => t.quote);
      const vol =
        prices.length >= 2
          ? bayesianShrunkVolatility(prices, market.symbol)
          : null;
      const bpv =
        market.family === "jump" && prices.length >= 2
          ? bipowerVolatility(prices, market.symbol)
          : null;
      const effHorizon = plan
        ? plan.unit === "m"
          ? plan.duration * 60
          : plan.duration
        : 10;
      return {
        ...base,
        watched: watchedRef.current.has(market.symbol),
        samples: features?.samples ?? 0,
        ready: features?.ready ?? false,
        spot: features && features.spot > 0 ? features.spot : null,
        atrRatio: features?.atrRatio ?? null,
        diffusiveAtrRatio: features?.diffusiveAtrRatio ?? null,
        efficiency30:
          market.family === "jump"
            ? (features?.diffusiveEfficiency30 ??
              features?.efficiency30 ??
              null)
            : (features?.efficiency30 ?? null),
        hurst: features?.hurst ?? null,
        jumpCleanHurst: features?.jumpCleanHurst ?? null,
        ticksSinceJump: features?.ticksSinceJump ?? null,
        jumpHazardPct:
          market.family === "jump"
            ? (plan?.jumpHazardPct ?? mertonJumpHazard(effHorizon) * 100)
            : null,
        regime: plan?.regime ?? signal?.regime ?? null,
        regimeLabel: plan?.regimeLabel ?? signal?.label ?? "",
        posterior: plan?.posterior ?? signal?.posterior ?? null,
        contract: plan?.contract ?? signal?.contract ?? null,
        hlBarrier: plan?.hlBarrier ?? false,
        growthRate: plan?.growthRate ?? null,
        direction: plan?.direction ?? signal?.direction ?? 0,
        duration: plan?.duration ?? null,
        unit: plan?.unit ?? null,
        barrier: plan?.barrier ?? null,
        barrier2: plan?.barrier2 ?? null,
        sigmaRealized: plan?.sigmaRealized ?? vol?.sigmaRealized ?? null,
        sigmaBpv: plan?.sigmaBpv ?? bpv?.sigmaBpv ?? null,
        sigmaImplied: fresh?.sigmaImplied ?? null,
        pRealized:
          fresh && fresh.evidence.n >= MIN_WINDOWS ? fresh.pRealized : null,
        pImplied: fresh?.pImplied ?? null,
        evPct: fresh && fresh.evidence.n >= MIN_WINDOWS ? fresh.evPct : null,
        evPerSec:
          fresh && fresh.evidence.n >= MIN_WINDOWS ? fresh.evPerSec : null,
        quoteAgeMs: fresh ? now - fresh.fetchedAt : null,
        historyError: historyErrorsRef.current.get(market.symbol) ?? null,
        contractError: contractErrorsRef.current.get(market.symbol) ?? null,
        quoteError: quoteErrorsRef.current.get(market.symbol) ?? null,
      };
    });
    setRows(next);
  }, []);

  const recomputeSymbol = useCallback(
    (symbol: string) => {
      const history = historiesRef.current.get(symbol) ?? [];
      const features = computeQuantFeatures(history, symbol);
      featuresRef.current.set(symbol, features);
      if (!features.ready) {
        signalsRef.current.delete(symbol);
        candidatePlansRef.current.delete(symbol);
        plansRef.current.delete(symbol);
        quotesRef.current.delete(symbol);
        publishRows();
        return;
      }
      const signal = classifyQuantRegime(features, symbol);
      if (signal) signalsRef.current.set(symbol, signal);
      else signalsRef.current.delete(symbol);
      const capabilities = capabilitiesRef.current.get(symbol);
      const maxAllowedStake = fixedStakeRef.current;
      const rawCandidates =
        signal && capabilities
          ? buildMultiHorizonCandidates({
              symbol,
              features,
              signal,
              capabilities: { ...capabilities, ACCU: undefined },
              history,
              horizonMode: horizonModeRef.current,
              maxAllowedStake,
            })
          : [];
      const candidates = rawCandidates.filter(
        (c) => !(c.hlBarrier && spotOnlyCallPutRef.current.has(symbol)),
      );
      const fallback =
        candidates.length === 0 &&
        signal &&
        capabilities &&
        horizonModeRef.current === "auto"
          ? buildQuantTradePlan({
              symbol,
              features,
              signal,
              capabilities,
              history,
              horizonMode: horizonModeRef.current,
            })
          : null;
      const list = (
        candidates.length > 0 ? candidates : fallback ? [fallback] : []
      ).filter(
        (p) =>
          checkTerms(p) &&
          !(p.hlBarrier && spotOnlyCallPutRef.current.has(symbol)) &&
          (p.minStake ?? QUANT_MIN_STAKE) <= fixedStakeRef.current,
      );
      if (list.length > 0) {
        candidatePlansRef.current.set(symbol, list);
        const existingSnap = quotesRef.current.get(symbol);
        const matching = existingSnap
          ? list.find((item) => item.key === existingSnap.key)
          : undefined;
        plansRef.current.set(symbol, matching ?? list[0]);
      } else {
        candidatePlansRef.current.delete(symbol);
        plansRef.current.delete(symbol);
      }
      const snapshot = quotesRef.current.get(symbol);
      if (snapshot && !list.some((item) => item.key === snapshot.key)) {
        quotesRef.current.delete(symbol);
      }
      publishRows();
      // Prioritize unquoted JD* symbols or balanced multi-pool quoting instead of letting 1HZ10V monopolize quoteBusyRef
      if (list.length > 0 && !quotesRef.current.has(symbol)) {
        if (quantFamily(symbol) === "jump" || quotesRef.current.size >= 1) {
          requestQuoteRef.current(symbol);
        }
      }
    },
    [publishRows],
  );

  const loadCapabilities = useCallback(
    async (symbol: string) => {
      if (
        capabilitiesRef.current.has(symbol) ||
        capabilityLoadingRef.current.has(symbol)
      )
        return;
      const session = sessionRef.current;
      if (!session) return;
      const generation = streamGenerationRef.current;
      retryAfter.current.set(symbol, Date.now() + 30000);
      capabilityLoadingRef.current.add(symbol);
      try {
        let offers: ContractOffer[] = [];
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            // Clean contracts_for call: { contracts_for: symbol, req_id } only.
            offers = await session.contractsFor(symbol);
            break;
          } catch (error) {
            if (attempt === 1) throw error;
            await new Promise<void>((resolve) =>
              window.setTimeout(resolve, 600),
            );
            if (
              !aliveRef.current ||
              generation !== streamGenerationRef.current ||
              !watchedRef.current.has(symbol)
            )
              return;
          }
        }
        if (
          !aliveRef.current ||
          generation !== streamGenerationRef.current ||
          !watchedRef.current.has(symbol)
        )
          return;
        const capabilities = extractQuantCapabilities(offers);
        if (!Object.keys(capabilities).some((k) => k !== "ACCU"))
          throw Error(
            "No supported fixed-payout contracts. Retrying in 30 seconds.",
          );
        capabilitiesRef.current.set(symbol, capabilities);
        contractErrorsRef.current.delete(symbol);
        recomputeSymbol(symbol);
      } catch (error) {
        if (aliveRef.current && watchedRef.current.has(symbol)) {
          contractErrorsRef.current.set(
            symbol,
            "contracts_for: " + describeError(error),
          );
          publishRows();
        }
      } finally {
        capabilityLoadingRef.current.delete(symbol);
      }
    },
    [publishRows, recomputeSymbol, sessionRef],
  );

  const stopSymbol = useCallback(
    (symbol: string) => {
      streamTokenRef.current += 1;
      pendingSubsRef.current.delete(symbol);
      seedBuffersRef.current.delete(symbol);
      activeStreamsRef.current.delete(symbol);
      const subscriptionId = streamsRef.current.get(symbol);
      streamsRef.current.delete(symbol);
      if (subscriptionId) {
        const session = sessionRef.current;
        if (session) void session.forget(subscriptionId).catch(() => undefined);
      }
      historiesRef.current.delete(symbol);
      received.current.delete(symbol);
      archive.current.delete(symbol);
      if (trials.current.delete(symbol)) setGaps((n) => n + 1);
      featuresRef.current.delete(symbol);
      signalsRef.current.delete(symbol);
      candidatePlansRef.current.delete(symbol);
      plansRef.current.delete(symbol);
      quotesRef.current.delete(symbol);
      lastQuoteAttemptRef.current.delete(symbol);
      historyErrorsRef.current.delete(symbol);
      contractErrorsRef.current.delete(symbol);
      quoteErrorsRef.current.delete(symbol);
      publishRows();
    },
    [publishRows, sessionRef],
  );

  const startSymbol = useCallback(
    async (symbol: string) => {
      const session = sessionRef.current;
      if (!session || !connectedRef.current || !watchedRef.current.has(symbol))
        return;
      if (
        pendingSubsRef.current.has(symbol) ||
        activeStreamsRef.current.has(symbol)
      )
        return;
      const token = ++streamTokenRef.current;
      const generation = streamGenerationRef.current;
      pendingSubsRef.current.set(symbol, token);
      retryAfter.current.set(symbol, Date.now() + 30000);
      seedBuffersRef.current.set(symbol, { token, ticks: [] });
      historyErrorsRef.current.delete(symbol);
      contractErrorsRef.current.delete(symbol);
      quoteErrorsRef.current.delete(symbol);
      publishRows();
      let history: Tick[] = [];
      try {
        history = await session.history(symbol, 5000, "ticks");
      } catch (error) {
        // RateLimit fallback: skip retrying ticks_history and subscribe directly to { ticks: symbol, subscribe: 1 }
        if (
          !isRateLimit(error) &&
          aliveRef.current &&
          watchedRef.current.has(symbol)
        ) {
          historyErrorsRef.current.set(
            symbol,
            "history: " + describeError(error),
          );
        }
      }
      const stillCurrent =
        aliveRef.current &&
        generation === streamGenerationRef.current &&
        pendingSubsRef.current.get(symbol) === token &&
        watchedRef.current.has(symbol);
      if (!stillCurrent) return;
      const seed = seedBuffersRef.current.get(symbol);
      archive.current.set(
        symbol,
        [...history, ...(seed?.ticks ?? [])].slice(-5000),
      );
      historiesRef.current.set(
        symbol,
        mergeHistory(history, seed?.ticks ?? []),
      );
      seedBuffersRef.current.delete(symbol);
      recomputeSymbol(symbol);
      void loadCapabilities(symbol);
      try {
        const subscriptionId = await session.subscribeTicksFor(symbol);
        const canKeep =
          aliveRef.current &&
          generation === streamGenerationRef.current &&
          watchedRef.current.has(symbol);
        if (!canKeep) {
          if (subscriptionId)
            void session.forget(subscriptionId).catch(() => undefined);
          return;
        }
        if (subscriptionId) streamsRef.current.set(symbol, subscriptionId);
        activeStreamsRef.current.add(symbol);
      } catch (error) {
        if (error instanceof DerivError && error.code === "AlreadySubscribed") {
          activeStreamsRef.current.add(symbol);
        } else if (aliveRef.current && watchedRef.current.has(symbol)) {
          historyErrorsRef.current.set(
            symbol,
            "stream: " + describeError(error),
          );
          publishRows();
        }
      } finally {
        if (pendingSubsRef.current.get(symbol) === token)
          pendingSubsRef.current.delete(symbol);
        if (aliveRef.current) recomputeSymbol(symbol);
      }
    },
    [loadCapabilities, publishRows, recomputeSymbol, sessionRef],
  );

  const scheduleStaggeredUniverse = useCallback(
    (symbolsList: readonly string[]) => {
      symbolsList.forEach((symbol, index) => {
        if (index === 0) {
          void startSymbol(symbol);
          return;
        }
        const timer = window.setTimeout(() => {
          staggerTimersRef.current = staggerTimersRef.current.filter(
            (id) => id !== timer,
          );
          if (aliveRef.current && watchedRef.current.has(symbol)) {
            void startSymbol(symbol);
          }
        }, index * QUANT_STAGGER_MS);
        staggerTimersRef.current.push(timer);
      });
    },
    [startSymbol],
  );

  const releaseWatch = useCallback(
    (contractId: number) => {
      const watchId = watchIdsRef.current.get(contractId);
      watchIdsRef.current.delete(contractId);
      if (watchId) {
        const session = sessionRef.current;
        if (session) void session.forget(watchId).catch(() => undefined);
      }
    },
    [sessionRef],
  );

  const clearSettlementTimer = useCallback(() => {
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  }, []);

  const clearCooldownTimer = useCallback(() => {
    if (cooldownTimerRef.current !== null) {
      window.clearTimeout(cooldownTimerRef.current);
      cooldownTimerRef.current = null;
    }
  }, []);

  const lockEngine = useCallback(
    (reason: string) => {
      hardLockedRef.current = true;
      setHardLocked(true);
      armedRef.current = false;
      setArmed(false);
      setPhase(reason);
      onNotice(reason, "bad");
    },
    [onNotice],
  );

  const showAdvisor = useCallback(
    (mode: SessionAdvisorMode) => {
      armedRef.current = false;
      setArmed(false);
      pausedRef.current = true;
      setPaused(true);
      coolingRef.current = false;
      setCooling(false);
      clearCooldownTimer();
      setPhase(
        mode === "TP_HIT" ? "Take profit reached." : "Stop loss reached.",
      );
      setAdvisor({
        mode,
        pnl: pnlRef.current,
        wins: winsRef.current,
        losses: lossesRef.current,
        peakLevel: 0,
        stopLoss: stopLossRef.current,
        takeProfit: takeProfitRef.current,
      });
    },
    [clearCooldownTimer],
  );

  const beginCooldown = useCallback(
    (reason: string) => {
      clearCooldownTimer();
      coolingRef.current = true;
      setCooling(true);
      setPhase(reason);
      cooldownTimerRef.current = window.setTimeout(() => {
        cooldownTimerRef.current = null;
        coolingRef.current = false;
        setCooling(false);
        if (!aliveRef.current || pausedRef.current || hardLockedRef.current)
          return;
        lastScanWindowStartRef.current = Date.now();
        setPhase(
          "Scanning prices. Only quotes that pass the price check qualify.",
        );
        // Advance interleaved cursor so JD* and 1HZ* alternate first-quote priority after every trade
        for (let step = 0; step < QUANT_INTERLEAVED_SYMBOLS.length; step += 1) {
          const idx =
            (quoteCursorRef.current + step) % QUANT_INTERLEAVED_SYMBOLS.length;
          const sym = QUANT_INTERLEAVED_SYMBOLS[idx];
          if (watchedRef.current.has(sym) && plansRef.current.has(sym)) {
            quoteCursorRef.current =
              (idx + 1) % QUANT_INTERLEAVED_SYMBOLS.length;
            requestQuoteRef.current(sym);
            break;
          }
        }
        maybeAutoRef.current();
      }, QUANT_COOLDOWN_MS);
    },
    [clearCooldownTimer],
  );

  const requestQuote = useCallback(
    (symbol: string) => {
      if (
        !aliveRef.current ||
        !connectedRef.current ||
        execRef.current ||
        activeRef.current ||
        activeIdsRef.current.size > 0 ||
        hardLockedRef.current ||
        coolingRef.current
      ) {
        return;
      }
      if (quoteBusyRef.current) return;
      const candidates = candidatePlansRef.current.get(symbol) ?? [];
      const fallback = plansRef.current.get(symbol);
      const list =
        candidates.length > 0 ? candidates : fallback ? [fallback] : [];
      if (list.length === 0) return;

      const now = Date.now();
      const snapshot = quotesRef.current.get(symbol);
      if (
        snapshot &&
        list.some((p) => p.key === snapshot.key) &&
        now - snapshot.fetchedAt < 6_500
      )
        return;
      const lastAttempt = lastQuoteAttemptRef.current.get(symbol) ?? 0;
      if (now - lastAttempt < 2_500) return;

      const session = sessionRef.current;
      if (!session) return;

      const generation = version.current;
      const progress = stats.current;
      const { batch, next } = quoteBatch(
        list,
        nextCandidate.current.get(symbol) ?? 0,
      );
      nextCandidate.current.set(symbol, next);
      const sourceAccount = accountIdRef.current;
      quoteBusyRef.current = true;
      setQuoteScanning(true);
      lastQuoteAttemptRef.current.set(symbol, now);
      quoteErrorsRef.current.delete(symbol);
      publishRows();

      void (async () => {
        try {
          const priced: QuantQuoteSnapshot[] = [];
          let lastErr = "";
          for (const candidate of batch) {
            if (
              version.current !== generation ||
              sourceAccount !== session.accountId ||
              execRef.current ||
              activeRef.current
            )
              break;
            if (
              !aliveRef.current ||
              !connectedRef.current ||
              !watchedRef.current.has(symbol)
            )
              break;
            const stake = fixedStakeRef.current;
            try {
              progress.attempts++;
              const requestedAt = Date.now();
              const quote = await requestPlanProposal(
                session,
                candidate,
                stake,
                currencyRef.current || "USD",
                spotOnlyCallPutRef.current,
              );
              const current = candidatePlansRef.current
                .get(symbol)
                ?.find((p) => p.key === candidate.key);
              if (
                !current ||
                Date.now() - requestedAt > 3000 ||
                generation !== version.current ||
                sourceAccount !== session.accountId
              ) {
                progress.changed++;
                continue;
              }
              const snap = checkedQuote(
                current,
                quote,
                archive.current.get(symbol) ?? [],
                config.current.stress,
                config.current.rule,
              );
              priced.push(snap);
              recordPrice(
                progress,
                snap.evidence.n,
                snap.evPct,
                snap.modelEv,
                minEvRef.current,
              );
              // Recheck a passing quote before a slower second request can make it stale.
              if (armedRef.current && snap.evPct >= minEvRef.current) break;
            } catch (err) {
              lastErr = describeError(err);
              progress.errors++;
              progress.lastError = symbol + " · " + lastErr;
            }
          }
          if (
            !aliveRef.current ||
            !connectedRef.current ||
            !watchedRef.current.has(symbol)
          )
            return;
          if (
            generation !== version.current ||
            sourceAccount !== accountIdRef.current ||
            sourceAccount !== session.accountId ||
            activeRef.current ||
            execRef.current
          )
            return;
          // The leading plan can disappear while another quote is in flight.
          // Pick the best remaining live contract, never recycle a stale barrier.
          const currentKeys = new Set(
            candidatePlansRef.current.get(symbol)?.map((p) => p.key),
          );
          const bestSnap = priced
            .filter(
              (q) => Date.now() - q.fetchedAt < 3000 && currentKeys.has(q.key),
            )
            .reduce<QuantQuoteSnapshot | undefined>(
              (best, q) =>
                !best || betterQuote(q, best, minEvRef.current) ? q : best,
              undefined,
            );
          if (bestSnap) {
            const ticks = archive.current.get(symbol);
            const last = ticks?.at(-1);
            if (
              last &&
              Date.now() - (received.current.get(symbol) ?? 0) < 5000 &&
              bestSnap.evidence.n >= MIN_WINDOWS &&
              !trials.current.has(symbol) &&
              activeStreamsRef.current.has(symbol)
            ) {
              trials.current.set(symbol, {
                plan: bestSnap.plan,
                quote: bestSnap.quote,
                ev: bestSnap.strictEv,
                raw: bestSnap.raw,
                p: bestSnap.strictP,
                step: bestSnap.evidence.step,
                last: last.epoch,
                signalTime: Date.now(),
                gate: minEvRef.current,
              });
            }
            plansRef.current.set(symbol, bestSnap.plan);
            quotesRef.current.set(symbol, bestSnap);
            quoteErrorsRef.current.delete(symbol);
            publishRows();
            maybeAutoRef.current();
          } else if (priced.length) {
            progress.changed++;
          } else if (lastErr) {
            quoteErrorsRef.current.set(symbol, "proposal: " + lastErr);
            publishRows();
          }
        } finally {
          quoteBusyRef.current = false;
          if (aliveRef.current) setQuoteScanning(false);
        }
      })();
    },
    [publishRows, sessionRef],
  );
  requestQuoteRef.current = requestQuote;

  const executePlan = useCallback(
    async (symbol: string, origin: OrderOrigin, approval?: ConfirmIntent) => {
      const kind = accountKindRef.current,
        turn = activity.current;
      if (
        config.current.error ||
        kind === "unknown" ||
        (origin === "demoTest" &&
          (kind !== "demo" || !approval || armedRef.current)) ||
        (kind === "real" && origin === "manual" && !approval)
      )
        return;
      if (origin === "auto" && !armedRef.current) return;
      if (
        !aliveRef.current ||
        !connectedRef.current ||
        execRef.current ||
        activeRef.current ||
        activeIdsRef.current.size > 0
      )
        return;
      if (hardLockedRef.current || pausedRef.current || coolingRef.current)
        return;
      if (pnlRef.current >= takeProfitRef.current) {
        showAdvisor("TP_HIT");
        return;
      }
      if (pnlRef.current <= -stopLossRef.current) {
        showAdvisor(winsRef.current > 0 ? "SL_PARTIAL_WINS" : "SL_ZERO_WINS");
        return;
      }
      const session = sessionRef.current;
      if (!session) return;
      const initialPlan = plansRef.current.get(symbol);
      if (!initialPlan) {
        if (origin === "manual")
          onNotice("No executable regime is active for " + symbol + ".", "bad");
        return;
      }
      const seen = quotesRef.current.get(symbol);
      if (
        !seen ||
        seen.key !== initialPlan.key ||
        Date.now() - seen.fetchedAt > QUOTE_LIFE ||
        !eligiblePrice(
          seen,
          minEvRef.current,
          kind,
          config.current.rule,
          origin,
          armedRef.current,
          !!approval,
        ) ||
        (approval && approval.key !== initialPlan.key)
      ) {
        setPhase("The reviewed setup expired. Wait for a new quote.");
        return;
      }
      execRef.current = true;
      setExecutingSymbol(symbol);
      setFocusedSymbol(symbol);
      setPhase(
        "Preparing fresh " +
          initialPlan.contract +
          " (" +
          formatQuantDuration(initialPlan.duration, initialPlan.unit) +
          ") proposal for " +
          symbol +
          "…",
      );
      const accountAtStart = accountIdRef.current;
      try {
        let planNow = initialPlan;
        const desired =
          origin === "demoTest"
            ? seen.stake
            : sizingModeRef.current === "fixed"
              ? fixedStakeRef.current
              : Math.min(
                  fixedStakeRef.current,
                  sizeQuantStake({
                    mode: "kelly",
                    balance: balanceRef.current ?? 0,
                    quote: seen.quote,
                    pRealized: seen.pRealized,
                    fixedStake: fixedStakeRef.current,
                    sessionPnl: pnlRef.current,
                  }),
                );
        if (desired < (initialPlan.minStake ?? QUANT_MIN_STAKE)) {
          setPhase("Stake is below this contract's minimum.");
          return;
        }
        const start = Date.now();
        const quote = await requestPlanProposal(
          session,
          planNow,
          desired,
          currencyRef.current,
          spotOnlyCallPutRef.current,
        );
        const currentPlan = plansRef.current.get(symbol);
        if (
          !currentPlan ||
          currentPlan.key !== initialPlan.key ||
          Date.now() - start > 3000 ||
          !watchedRef.current.has(symbol)
        ) {
          stats.current.refused++;
          quotesRef.current.delete(symbol);
          setPhase("Setup changed or quote was slow. No order sent.");
          return;
        }
        if (
          approval &&
          (quote.ask > (approval.ask ?? 0) ||
            quote.payout / quote.ask + 1e-9 <
              (approval.payout ?? Infinity) / (approval.ask ?? 1))
        ) {
          setPhase("Terms changed since review. Confirm a new quote.");
          return;
        }
        planNow = currentPlan;
        const metrics = checkedQuote(
          planNow,
          quote,
          archive.current.get(symbol) ?? [],
          config.current.stress,
          config.current.rule,
        );
        quotesRef.current.set(symbol, metrics);
        publishRows();
        if (
          !eligiblePrice(
            metrics,
            minEvRef.current,
            accountKindRef.current,
            config.current.rule,
            origin,
            armedRef.current,
            !!approval,
          )
        ) {
          if (turn !== activity.current || kind !== accountKindRef.current) {
            setPhase("Order cancelled. No order sent.");
            return;
          }
          stats.current.refused++;
          setPhase(
            "EV gate rejected " +
              symbol +
              " at " +
              metrics.evPct.toFixed(1) +
              "% (need +" +
              minEvRef.current.toFixed(1) +
              "%).",
          );
          if (origin === "manual") {
            onNotice(
              "The fresh proposal is below the +" +
                minEvRef.current.toFixed(1) +
                "% EV gate. No order sent.",
              "bad",
            );
          }
          return;
        }
        if (
          !aliveRef.current ||
          !connectedRef.current ||
          accountIdRef.current !== accountAtStart ||
          activeRef.current ||
          hardLockedRef.current
        ) {
          setPhase("Session changed before the buy — no order sent.");
          return;
        }
        const reason = lossCheck(
          pnlRef.current,
          quote.ask,
          stopLossRef.current,
          takeProfitRef.current,
          auditRef.current.length,
          config.current.maxTrades,
        );
        if (reason) {
          armedRef.current = false;
          setArmed(false);
          setPhase(reason);
          return;
        }
        if (Date.now() - (received.current.get(symbol) ?? 0) > 5000) {
          armedRef.current = false;
          setArmed(false);
          setPhase("Feed stale. No order sent.");
          return;
        }
        if (
          (origin === "demoTest" &&
            (kind !== "demo" ||
              armedRef.current ||
              !approval ||
              document.hidden)) ||
          (metrics.rule === "demoModel" && kind !== "demo") ||
          kind !== accountKindRef.current ||
          turn !== activity.current ||
          !session.live ||
          session !== sessionRef.current ||
          session.accountId !== accountAtStart ||
          !activeStreamsRef.current.has(symbol) ||
          currencyRef.current !== "USD" ||
          pausedRef.current ||
          config.current.error ||
          (origin === "auto" && !armedRef.current) ||
          (kind === "real" && document.hidden) ||
          balanceRef.current === null ||
          !Number.isFinite(balanceRef.current) ||
          balanceRef.current < quote.ask
        ) {
          armedRef.current = false;
          setArmed(false);
          setPhase(
            "Paused, balance too low or account changed. No order sent.",
          );
          return;
        }
        const buyPrice = quote.ask;
        const payout = quote.payout;
        if (buyPrice <= 0 || payout <= buyPrice) {
          setPhase("Proposal is not payable — no order sent.");
          return;
        }
        let contractId = 0;
        try {
          contractId = await session.buy(quote.id, buyPrice);
        } catch (error) {
          if (isAmbiguousPurchase(error)) {
            lockEngine(
              "Buy confirmation timed out. Execution locked; refresh before placing another order.",
            );
          } else {
            armedRef.current = false;
            setArmed(false);
            quotesRef.current.delete(symbol);
            setPhase("Buy rejected: " + describeError(error));
            if (origin === "manual")
              onNotice("Buy rejected: " + describeError(error), "bad");
          }
          return;
        }
        if (!Number.isSafeInteger(contractId) || contractId <= 0) {
          lockEngine(
            "Broker returned no contract id. Execution locked; refresh to reconcile.",
          );
          return;
        }
        if (!aliveRef.current) {
          // Never send an unsolicited sell after unmount.
          return;
        }
        const currentFeatures = featuresRef.current.get(symbol);
        const entrySpot = currentFeatures?.spot ?? 0;
        const initialSec =
          planNow.unit === "t"
            ? planNow.duration
            : planNow.unit === "s"
              ? planNow.duration
              : planNow.duration * 60;
        const position: QuantPosition = {
          id: contractId,
          symbol,
          regime: planNow.regime,
          entry: origin === "demoTest" ? "demoTest" : metrics.rule,
          regimeLabel:
            (origin === "demoTest"
              ? "DEMO TEST · "
              : metrics.rule === "demoModel"
                ? "DEMO MODEL · "
                : "") + planNow.regimeLabel,
          contract: planNow.contract,
          direction: planNow.direction,
          duration: planNow.duration,
          unit: planNow.unit,
          entrySpot,
          barrier: planNow.barrier,
          barrier2: planNow.barrier2 ?? null,
          barrierOffset: planNow.barrierOffset,
          pipSize: planNow.pipSize,
          sigmaRealized: planNow.sigmaRealized ?? 0.1,
          sigmaImplied: metrics.sigmaImplied ?? null,
          stake: buyPrice,
          buyPrice,
          payout,
          pRealized: metrics.pRealized,
          pImplied: metrics.pImplied,
          posterior: planNow.posterior,
          evPct: metrics.evPct,
          evPerSec: metrics.evPerSec ?? null,
          openedAt: Date.now(),
          ticksObserved: 0,
          bidPrice: buyPrice,
          bidHistory: [buyPrice],
          unrealized: 0,
          isValidToSell: false,
          isSold: false,
          exitMode: "pending",
          sellInFlight: false,
          sellAttempts: 0,
          sellBlocked: false,
          sellAcknowledged: false,
          watchId: "",
          status: "open",
          profit: null,
          remainingTicks: planNow.unit === "t" ? planNow.duration : initialSec,
          remainingSeconds: initialSec,
          peakBidProfit: 0,
        };
        activeRef.current = position;
        setActive(position);
        activeIdsRef.current.add(contractId);
        quotesRef.current.delete(symbol);
        clearSettlementTimer();
        settleTimerRef.current = window.setTimeout(
          () => {
            settleTimerRef.current = null;
            const current = activeRef.current;
            if (current && current.id === contractId && !current.isSold) {
              lockEngine(
                "Settlement update timed out for contract " +
                  contractId +
                  ". Execution locked; refresh and reconcile before trading.",
              );
            }
          },
          horizonTimeoutMs(planNow.duration, planNow.unit),
        );
        setPhase(
          "OPEN — tracking contract #" +
            contractId +
            " (" +
            planNow.contract +
            " " +
            formatQuantDuration(planNow.duration, planNow.unit) +
            ").",
        );
        let watchId = "";
        for (let attempt = 0; attempt < 2 && !watchId; attempt += 1) {
          try {
            watchId = await session.watch(contractId);
          } catch {
            watchId = "";
          }
        }
        if (!activeRef.current || activeRef.current.id !== contractId) {
          if (watchId) void session.forget(watchId).catch(() => undefined);
          return;
        }
        if (!watchId) {
          lockEngine(
            "Contract " +
              contractId +
              " opened but its settlement stream could not be attached. Execution locked; refresh to reconcile.",
          );
          return;
        }
        watchIdsRef.current.set(contractId, watchId);
        const tracked = activeRef.current;
        const next = { ...tracked, watchId };
        activeRef.current = next;
        setActive(next);
      } catch (error) {
        armedRef.current = false;
        setArmed(false);
        quotesRef.current.delete(symbol);
        setPhase("Quote/watch error: " + describeError(error));
        if (origin === "manual")
          onNotice("Execution error: " + describeError(error), "bad");
      } finally {
        execRef.current = false;
        setExecutingSymbol(null);
      }
    },
    [
      clearSettlementTimer,
      lockEngine,
      onNotice,
      publishRows,
      sessionRef,
      showAdvisor,
    ],
  );

  const triggerSell = useCallback(
    (position: QuantPosition) => {
      // Mandatory Final-Tick Sell Guard: never send sell when remainingTicks <= 1, remainingSeconds <= 2, or isSold === true.
      if (
        position.isSold ||
        position.remainingTicks <= 1 ||
        position.remainingSeconds <= 2 ||
        position.sellAcknowledged ||
        position.sellInFlight ||
        position.sellBlocked ||
        position.sellAttempts >= 3
      ) {
        return;
      }
      const session = sessionRef.current;
      if (!session) return;
      const attempt = position.sellAttempts + 1;
      const next: QuantPosition = {
        ...position,
        sellInFlight: true,
        sellAttempts: attempt,
        sellAcknowledged: false,
        exitMode: "early",
      };
      activeRef.current = next;
      setActive(next);
      setPhase(
        "Asymmetric early-exit sell sent on #" +
          position.id +
          " (attempt " +
          attempt +
          "/3).",
      );
      // Clean sell call: sends { sell: contractId, price: 0, req_id } only (no loginid).
      void session
        .sell(position.id, 0)
        .then(() => {
          const current = activeRef.current;
          if (!current || current.id !== position.id || current.isSold) return;
          const cleared = {
            ...current,
            sellInFlight: false,
            sellAcknowledged: true,
          };
          activeRef.current = cleared;
          setActive(cleared);
          setPhase("Early sell accepted — awaiting sold settlement frame.");
        })
        .catch((error) => {
          const current = activeRef.current;
          if (!current || current.id !== position.id || current.isSold) return;
          const detail = describeError(error);
          // Suppress red error banner when contract expired/settled mid-flight ("not found among your open positions").
          if (isBenignClosedPositionError(detail)) {
            const benign: QuantPosition = {
              ...current,
              sellInFlight: false,
              sellBlocked: true,
              sellAcknowledged: false,
              exitMode: "pending",
            };
            activeRef.current = benign;
            setActive(benign);
            setPhase(
              "Contract reached expiry settlement before sell — awaiting final payout frame.",
            );
            return;
          }
          const blocked = attempt >= 3;
          const failed: QuantPosition = {
            ...current,
            sellInFlight: false,
            sellAttempts: attempt,
            sellBlocked: blocked,
            sellAcknowledged: false,
            exitMode: "pending",
          };
          activeRef.current = failed;
          setActive(failed);
          if (blocked) {
            setPhase(
              "Early sell rejected three times; holding cleanly to expiry.",
            );
          } else {
            setPhase(
              "Early sell rejected: " + detail + ". Will retry on a valid bid.",
            );
          }
          onNotice("Early-exit sell rejected: " + detail, "bad");
        });
    },
    [onNotice, sessionRef],
  );

  const finalizePosition = useCallback(
    (position: QuantPosition, frame: ContractFrame) => {
      if (
        frame.profit === null &&
        frame.sellPrice === null &&
        frame.status !== "lost" &&
        !(frame.status === "won" && frame.payout > 0)
      ) {
        lockEngine(
          "Settlement amount missing. Check your statement before continuing.",
        );
        return;
      }
      if (finalizingRef.current.has(position.id)) return;
      finalizingRef.current.add(position.id);
      clearSettlementTimer();
      releaseWatch(position.id);
      activeIdsRef.current.delete(position.id);

      const buyCost = frame.buyPrice > 0 ? frame.buyPrice : position.buyPrice;
      const net = round2(
        frame.profit ??
          (frame.sellPrice !== null
            ? frame.sellPrice - buyCost
            : frame.status === "won"
              ? frame.payout - buyCost
              : -buyCost),
      );
      const won = net > 0;
      const earlyProceeds =
        frame.sellPrice !== null &&
        frame.sellPrice < position.payout - 0.005 &&
        frame.sellPrice > 0;
      const exitLabel: "EARLY SELL" | "EXPIRY" =
        position.sellAcknowledged ||
        (position.exitMode === "early" && earlyProceeds)
          ? "EARLY SELL"
          : "EXPIRY";

      const row: QuantAuditRow = {
        at: new Date().toISOString(),
        symbol: position.symbol,
        entry: position.entry,
        regime: position.regimeLabel || String(position.regime),
        contract: position.contract,
        pRealized: position.pRealized,
        pImplied: position.pImplied,
        evPct: position.evPct,
        stake: buyCost,
        exitMode: exitLabel,
        net,
        won,
      };
      const nextAudit = [row, ...auditRef.current].slice(0, 250);
      auditRef.current = nextAudit;
      setAudit(nextAudit);

      const nextPnl = round2(pnlRef.current + net);
      pnlRef.current = nextPnl;
      setPnl(nextPnl);
      const nextWins = winsRef.current + (won ? 1 : 0);
      const nextLosses = lossesRef.current + (won ? 0 : 1);
      winsRef.current = nextWins;
      lossesRef.current = nextLosses;
      setWins(nextWins);
      setLosses(nextLosses);
      if (quantFamily(position.symbol) === "jump") {
        const nextJd = jdRoundsRef.current + 1;
        jdRoundsRef.current = nextJd;
        setJdRounds(nextJd);
      } else {
        const nextVol = volRoundsRef.current + 1;
        volRoundsRef.current = nextVol;
        setVolRounds(nextVol);
      }
      activeRef.current = null;
      setActive(null);
      quotesRef.current.delete(position.symbol);
      setPhase(
        (exitLabel === "EARLY SELL"
          ? "Early harvest booked "
          : "Expiry booked ") +
          (net >= 0 ? "+" : "") +
          net.toFixed(2) +
          " " +
          (currencyRef.current || "USD") +
          ".",
      );
      publishRows();

      if (nextPnl >= takeProfitRef.current) {
        showAdvisor("TP_HIT");
        return;
      }
      if (nextPnl <= -stopLossRef.current) {
        showAdvisor(nextWins > 0 ? "SL_PARTIAL_WINS" : "SL_ZERO_WINS");
        return;
      }
      const stop = lossCheck(
        nextPnl,
        sizingModeRef.current === "fixed"
          ? fixedStakeRef.current
          : QUANT_MIN_STAKE,
        stopLossRef.current,
        takeProfitRef.current,
        nextAudit.length,
        config.current.maxTrades,
      );
      if (stop) {
        armedRef.current = false;
        setArmed(false);
        setPhase(stop);
        return;
      }
      const breaker = edgeDriftBreaker(
        [...auditRef.current]
          .reverse()
          .filter(
            (r) =>
              r.exitMode === "EXPIRY" &&
              r.entry === position.entry &&
              r.entry !== "demoTest",
          ),
      );
      if (breaker.triggered) {
        armedRef.current = false;
        setArmed(false);
        pausedRef.current = true;
        setPaused(true);
        setPhase(
          "Accuracy pause · " +
            pc(breaker.winRate) +
            " expiry wins vs " +
            pc(breaker.breakeven) +
            " average break-even over " +
            breaker.trades +
            " trades. Review before reset.",
        );
        return;
      }
      beginCooldown(
        "Settled — " +
          QUANT_COOLDOWN_MS / 1_000 +
          "s cooldown before next surface scan.",
      );
    },
    [
      beginCooldown,
      clearSettlementTimer,
      publishRows,
      releaseWatch,
      showAdvisor,
    ],
  );

  const handleContract = useCallback(
    (raw: unknown) => {
      const frame = parseContractFrame(raw);
      if (!frame) return;
      const current = activeRef.current;
      if (!current || current.id !== frame.id) return;
      if (frame.isSold) {
        finalizePosition(current, frame);
        return;
      }
      const nowSec = Date.now() / 1000;
      const elapsedSeconds = Math.max(
        0,
        (Date.now() - current.openedAt) / 1000,
      );
      const totalSeconds =
        current.unit === "t"
          ? current.duration
          : current.unit === "s"
            ? current.duration
            : current.duration * 60;
      const remainingSeconds =
        current.contract === "ACCU"
          ? 30
          : frame.dateExpiry !== null
            ? Math.max(0, frame.dateExpiry - nowSec)
            : Math.max(0, totalSeconds - elapsedSeconds);
      const remainingTicks =
        current.contract === "ACCU"
          ? 8
          : current.unit === "t"
            ? frame.tickCount !== null && frame.currentTick !== null
              ? Math.max(0, frame.tickCount - frame.currentTick)
              : Math.max(
                  0,
                  current.duration -
                    Math.max(current.ticksObserved, Math.floor(elapsedSeconds)),
                )
            : Math.ceil(remainingSeconds);

      const buyPrice = frame.buyPrice > 0 ? frame.buyPrice : current.buyPrice;
      const unrealized = frame.bidPrice - buyPrice;
      const bidHistory =
        frame.bidPrice > 0
          ? [...current.bidHistory.slice(-39), frame.bidPrice]
          : current.bidHistory;

      const next: QuantPosition = {
        ...current,
        buyPrice,
        payout:
          current.contract === "ACCU"
            ? current.payout
            : frame.payout > 0
              ? frame.payout
              : current.payout,
        bidPrice: frame.bidPrice,
        bidHistory,
        unrealized,
        isValidToSell: frame.isValidToSell,
        isSold: false,
        status: frame.status || current.status,
        profit: frame.profit,
        remainingTicks,
        remainingSeconds,
        peakBidProfit: Math.max(current.peakBidProfit, unrealized),
      };
      activeRef.current = next;
      setActive(next);
      if (
        !next.sellAcknowledged &&
        shouldHarvest({
          enabled: earlyExitRef.current,
          targetCapturePct: captureRef.current,
          buyPrice: next.buyPrice,
          payout: next.payout,
          bidPrice: next.bidPrice,
          isValidToSell: next.isValidToSell,
          isSold: false,
          contract: next.contract,
          peakBidProfit: next.peakBidProfit,
          remainingTicks: next.remainingTicks,
          remainingSeconds: next.remainingSeconds,
        })
      ) {
        triggerSell(next);
      }
    },
    [finalizePosition, triggerSell],
  );

  const maybeAuto = useCallback(() => {
    if (!aliveRef.current || !connectedRef.current || !armedRef.current) return;
    if (pausedRef.current || hardLockedRef.current || coolingRef.current)
      return;
    if (execRef.current || activeRef.current || activeIdsRef.current.size > 0)
      return;
    const now = Date.now();
    const plans = [...plansRef.current.values()].filter((p) =>
      watchedRef.current.has(p.symbol),
    );
    const hasReadyJdPlan = plans.some((p) => p.family === "jump");
    const hasReadyVolPlan = plans.some((p) => p.family !== "jump");

    const freshQuotes = [...quotesRef.current.values()].filter((snapshot) => {
      const plan = plans.find((item) => item.key === snapshot.key);
      return (
        plan !== undefined &&
        now - (received.current.get(plan.symbol) ?? 0) <= 5000 &&
        now - snapshot.fetchedAt <= QUOTE_LIFE
      );
    });

    // Prevent continuous 1HZ* indices from jumping the queue before at least one JD* proposal arrives
    const hasFreshJdQuote = freshQuotes.some((s) => s.plan.family === "jump");
    const hasFreshVolQuote = freshQuotes.some((s) => s.plan.family !== "jump");
    if (
      hasReadyJdPlan &&
      hasReadyVolPlan &&
      (!hasFreshJdQuote || !hasFreshVolQuote) &&
      now - lastScanWindowStartRef.current < 2_400
    ) {
      return;
    }

    const totalTrades = jdRoundsRef.current + volRoundsRef.current;
    const jdShare =
      totalTrades > 0
        ? jdRoundsRef.current / totalTrades
        : QUANT_JD_TARGET_SHARE;
    const ranked = rankDualPoolCandidates(
      freshQuotes.map((snapshot) => ({
        symbol: snapshot.plan.symbol,
        family: snapshot.plan.family,
        evPct: snapshot.evPct,
        evPerSec: snapshot.evPerSec,
        payload: snapshot,
      })),
      {
        jdTrades: jdRoundsRef.current,
        volTrades: volRoundsRef.current,
        totalTrades,
        jdShare,
      },
      minEvRef.current,
    );

    if (ranked.length > 0) {
      void executePlan(ranked[0].symbol, "auto");
    }
  }, [executePlan]);
  maybeAutoRef.current = maybeAuto;

  const armNow = useCallback(() => {
    if (!connectedRef.current) {
      onConnect();
      return;
    }
    if (
      hardLockedRef.current ||
      pausedRef.current ||
      activeRef.current ||
      execRef.current
    )
      return;
    lastScanWindowStartRef.current = Date.now();
    setArmed(true);
    armedRef.current = true;
    setPhase(
      (config.current.rule === "demoModel"
        ? "Demo model on. Waiting for estimated EV of +"
        : "Auto Trade on. Waiting for a checked return of +") +
        minEvRef.current.toFixed(1) +
        "%.",
    );
    for (const sym of QUANT_INTERLEAVED_SYMBOLS) {
      if (watchedRef.current.has(sym) && plansRef.current.has(sym)) {
        requestQuoteRef.current(sym);
        break;
      }
    }
    maybeAutoRef.current();
  }, [onConnect]);

  const openConfirm = useCallback((intent: ConfirmIntent) => {
    if (intent.symbol) {
      const q = quotesRef.current.get(intent.symbol);
      if (!q) return;
      intent = { ...intent, key: q.key, ask: q.stake, payout: q.quote.payout };
    }
    confirmAccountRef.current = accountIdRef.current;
    setConfirmChecked(false);
    setConfirmIntent(intent);
  }, []);

  const requestArm = useCallback(() => {
    if (!connectedRef.current) {
      onConnect();
      return;
    }
    if (hardLockedRef.current) {
      onNotice(
        "Execution is hard-locked. Refresh and reconcile the open contract first.",
        "bad",
      );
      return;
    }
    if (pausedRef.current) {
      onNotice(
        "The session is paused by the risk advisor. Reset the session before arming.",
        "bad",
      );
      return;
    }
    if (activeRef.current || activeIdsRef.current.size > 0 || execRef.current) {
      onNotice(
        "Wait for the open contract to settle before arming again.",
        "bad",
      );
      return;
    }
    if (accountKindRef.current !== "demo") {
      openConfirm({ kind: "arm" });
      return;
    }
    armNow();
  }, [armNow, onConnect, onNotice, openConfirm]);

  const requestExecute = useCallback(
    (symbol: string) => {
      if (!connectedRef.current) {
        onConnect();
        return;
      }
      if (hardLockedRef.current) {
        onNotice(
          "Execution is hard-locked. Refresh before placing another order.",
          "bad",
        );
        return;
      }
      if (pausedRef.current) {
        onNotice(
          "The session is paused by the risk advisor. Reset before executing.",
          "bad",
        );
        return;
      }
      if (
        activeRef.current ||
        activeIdsRef.current.size > 0 ||
        execRef.current
      ) {
        onNotice("Another execution lock is active.", "bad");
        return;
      }
      if (coolingRef.current) {
        onNotice(
          "Post-trade cooldown active. Wait briefly before executing.",
          "bad",
        );
        return;
      }
      const plan = plansRef.current.get(symbol);
      const snapshot = quotesRef.current.get(symbol);
      if (!plan || !snapshot || snapshot.key !== plan.key) {
        onNotice(
          "No live proposal for " + symbol + " yet. Requesting quote now.",
          "bad",
        );
        requestQuoteRef.current(symbol);
        return;
      }
      if (armedRef.current || config.current.error) return;
      if (snapshot.evPct < minEvRef.current) {
        onNotice(
          symbol +
            " is at " +
            snapshot.evPct.toFixed(1) +
            "% EV, below the +" +
            minEvRef.current.toFixed(1) +
            "% gate.",
          "bad",
        );
        return;
      }
      if (accountKindRef.current !== "demo") {
        openConfirm({ kind: "execute", symbol });
        return;
      }
      void executePlan(symbol, "manual");
    },
    [executePlan, onConnect, onNotice, openConfirm],
  );

  const confirmReal = useCallback(() => {
    const intent = confirmIntent;
    if (!intent || !confirmChecked) return;
    if (
      confirmAccountRef.current !== accountIdRef.current ||
      accountKindRef.current === "demo"
    ) {
      setConfirmIntent(null);
      onNotice(
        "Account changed while confirming. The real-money action was cancelled.",
        "bad",
      );
      return;
    }

    setConfirmIntent(null);
    setConfirmChecked(false);
    if (intent.kind === "arm") armNow();
    else if (intent.symbol) void executePlan(intent.symbol, "manual", intent);
  }, [armNow, confirmChecked, confirmIntent, executePlan, onNotice]);

  const toggleWatch = useCallback(
    (symbol: string) => {
      if (
        activeRef.current ||
        activeIdsRef.current.size > 0 ||
        execRef.current
      ) {
        onNotice(
          "Symbol routing is locked while a contract is being executed or is open.",
          "bad",
        );
        return;
      }
      stats.current = scanStats();
      const next = new Set(watchedRef.current);
      if (next.has(symbol)) next.delete(symbol);
      else next.add(symbol);
      watchedRef.current = next;
      setWatched(next);
      if (next.has(symbol)) {
        if (connectedRef.current) void startSymbol(symbol);
      } else {
        stopSymbol(symbol);
      }
      publishRows();
    },
    [onNotice, publishRows, startSymbol, stopSymbol],
  );

  const applyHorizonMode = useCallback(
    (nextMode: QuantHorizonMode) => {
      invalidate();
      horizonModeRef.current = nextMode;
      setHorizonMode(nextMode);
      quotesRef.current.clear();
      for (const market of QUANT_UNIVERSE) {
        if (watchedRef.current.has(market.symbol))
          recomputeSymbol(market.symbol);
      }
    },
    [recomputeSymbol],
  );

  const resetSession = useCallback(() => {
    if (activeRef.current || execRef.current) {
      onNotice(
        "Wait for the open contract to settle before resetting the session.",
        "bad",
      );
      return;
    }
    if (hardLockedRef.current) {
      onNotice(
        "Hard lock requires a page refresh and reconciliation; the session cannot be reset in place.",
        "bad",
      );
      return;
    }
    clearCooldownTimer();
    activity.current++;
    invalidate();
    auditRef.current = [];
    setAudit([]);
    pnlRef.current = 0;
    setPnl(0);
    winsRef.current = 0;
    lossesRef.current = 0;
    jdRoundsRef.current = 0;
    volRoundsRef.current = 0;
    setWins(0);
    setLosses(0);
    setJdRounds(0);
    setVolRounds(0);
    setAdvisor(null);
    setPaused(false);
    pausedRef.current = false;
    setArmed(false);
    armedRef.current = false;

    setPhase("Session reset — risk counters cleared.");
    for (const market of QUANT_UNIVERSE) {
      if (watchedRef.current.has(market.symbol))
        requestQuoteRef.current(market.symbol);
    }
  }, [clearCooldownTimer, onNotice]);

  // Exact 9-column CSV schema preserved
  const exportAudit = useCallback(() => {
    if (auditRef.current.length === 0) {
      onNotice("The audit log is empty.", "bad");
      return;
    }
    const header = [
      "Timestamp",
      "Symbol",
      "Regime",
      "Contract",
      "P_checked / P_implied",
      "EV %",
      "Stake",
      "Exit Mode (EARLY SELL / EXPIRY)",
      "Net P&L",
    ].join(",");
    const body = auditRef.current.map((row) =>
      [
        csvCell(row.at),
        csvCell(row.symbol),
        csvCell(String(row.regime)),
        csvCell(row.contract),
        csvCell(row.pRealized.toFixed(3) + " / " + row.pImplied.toFixed(3)),
        csvCell(row.evPct.toFixed(2)),
        csvCell(row.stake.toFixed(2)),
        csvCell(row.exitMode),
        csvCell(row.net.toFixed(2)),
      ].join(","),
    );
    const blob = new Blob([[header, ...body].join("\n")], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download =
      "quant-desk-audit-" + new Date().toISOString().slice(0, 10) + ".csv";
    anchor.click();
    URL.revokeObjectURL(url);
    onNotice("Quant Desk audit CSV exported.", "ok");
  }, [onNotice]);

  const teardownStreams = useCallback(() => {
    streamGenerationRef.current += 1;
    for (const timer of staggerTimersRef.current) window.clearTimeout(timer);
    staggerTimersRef.current = [];
    const session = sessionRef.current;
    if (session) {
      for (const subscriptionId of streamsRef.current.values())
        void session.forget(subscriptionId).catch(() => undefined);
      for (const watchId of watchIdsRef.current.values())
        void session.forget(watchId).catch(() => undefined);
    }
    streamsRef.current.clear();
    retryAfter.current.clear();
    nextCandidate.current.clear();
    stats.current = scanStats();
    activeStreamsRef.current.clear();
    pendingSubsRef.current.clear();
    seedBuffersRef.current.clear();
    watchIdsRef.current.clear();
    historiesRef.current.clear();
    archive.current.clear();
    received.current.clear();
    trials.current.clear();
    version.current++;
    featuresRef.current.clear();
    signalsRef.current.clear();
    candidatePlansRef.current.clear();
    plansRef.current.clear();
    quotesRef.current.clear();
    lastQuoteAttemptRef.current.clear();
    contractErrorsRef.current.clear();
    quoteErrorsRef.current.clear();
    capabilityLoadingRef.current.clear();
  }, [sessionRef]);

  const handleTick = useCallback(
    (symbol: string, tick: Tick) => {
      if (!aliveRef.current || !watchedRef.current.has(symbol)) return;
      if (!Number.isFinite(tick.quote) || tick.quote <= 0) return;
      const seed = seedBuffersRef.current.get(symbol);
      if (seed) {
        seed.ticks.push(tick);
        if (seed.ticks.length > 220) seed.ticks.shift();
        return;
      }
      const history = historiesRef.current.get(symbol) ?? [];
      const last = history[history.length - 1];
      if (last && last.epoch > 0 && tick.epoch > 0 && tick.epoch <= last.epoch)
        return;
      received.current.set(symbol, Date.now());
      const tape = archive.current.get(symbol) ?? [];
      tape.push(tick);
      if (tape.length > 5000) tape.shift();
      archive.current.set(symbol, tape);
      const trial = trials.current.get(symbol);
      if (trial) {
        const result = follow(trial, tick);
        if (result !== null) {
          trials.current.delete(symbol);
          if (result === "gap") setGaps((n) => n + 1);
          else setPaper((old) => [result, ...old].slice(0, 500));
        }
      }
      historiesRef.current.set(symbol, mergeHistory(history, [tick]));
      historyErrorsRef.current.delete(symbol);

      // Update tick counter on active position so final-tick guard is tick-exact
      const openPos = activeRef.current;
      if (openPos && openPos.symbol === symbol && !openPos.isSold) {
        const nextTicksObserved = openPos.ticksObserved + 1;
        const nextRemTicks =
          openPos.unit === "t"
            ? Math.max(0, openPos.duration - nextTicksObserved)
            : openPos.remainingTicks;
        const updatedPos = {
          ...openPos,
          ticksObserved: nextTicksObserved,
          remainingTicks: nextRemTicks,
        };
        activeRef.current = updatedPos;
        setActive(updatedPos);
      }

      recomputeSymbol(symbol);
    },
    [recomputeSymbol],
  );
  tickHandlerRef.current = handleTick;
  contractHandlerRef.current = handleContract;

  useEffect(() => {
    aliveRef.current = true;
    publishRows();
    return () => {
      aliveRef.current = false;
      teardownStreams();
      clearSettlementTimer();
      clearCooldownTimer();
    };
  }, [clearCooldownTimer, clearSettlementTimer, publishRows, teardownStreams]);

  useEffect(() => {
    const session = sessionRef.current;
    if (!session || !connected) return;
    sessionLiveRef.current = session;
    const handler = (symbol: string, tick: Tick) =>
      tickHandlerRef.current(symbol, tick);
    session.onTickAny = handler;
    return () => {
      if (session.onTickAny === handler) session.onTickAny = null;
    };
  }, [connected, sessionRef]);

  useEffect(() => {
    const handler = (payload: unknown) => contractHandlerRef.current(payload);
    bindContractListener(handler);
    return () => bindContractListener(null);
  }, [bindContractListener]);

  useEffect(() => {
    const guard = (): string | null => {
      const current = activeRef.current;
      if (current) {
        return (
          "Contract #" +
          current.id +
          " is still open. Use early exit or wait for settlement before leaving Quant Desk."
        );
      }
      if (activeIdsRef.current.size > 0 || execRef.current) {
        return "An execution is in flight. Wait for the broker acknowledgement before leaving Quant Desk.";
      }
      return null;
    };
    bindNavigationGuard(guard);
    return () => bindNavigationGuard(null);
  }, [bindNavigationGuard]);

  useEffect(() => {
    if (!connected) return;
    const missing = QUANT_INTERLEAVED_SYMBOLS.filter(
      (sym) =>
        watchedRef.current.has(sym) &&
        !activeStreamsRef.current.has(sym) &&
        !pendingSubsRef.current.has(sym),
    );
    if (missing.length > 0) {
      scheduleStaggeredUniverse(missing);
    }
    for (const symbol of [...activeStreamsRef.current]) {
      if (!watchedRef.current.has(symbol)) stopSymbol(symbol);
    }
  }, [connected, watched, scheduleStaggeredUniverse, stopSymbol]);

  // Retry transient missing streams or contract lists one at a time, never buy requests.
  useEffect(() => {
    if (!connected) return;
    const timer = setInterval(() => {
      if (
        !aliveRef.current ||
        !connectedRef.current ||
        activeRef.current ||
        execRef.current ||
        hardLockedRef.current
      )
        return;
      for (const sym of watchedRef.current) {
        const retry = retryAfter.current.get(sym);
        if (
          !retry ||
          Date.now() < retry ||
          pendingSubsRef.current.has(sym) ||
          capabilityLoadingRef.current.has(sym)
        )
          continue;
        if (!activeStreamsRef.current.has(sym)) {
          void startSymbol(sym);
          break;
        }
        if (!capabilitiesRef.current.has(sym)) {
          void loadCapabilities(sym);
          break;
        }
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [connected, startSymbol, loadCapabilities]);

  // Interleaved 750ms Round-Robin Proposal Scanner: guarantees 1HZ* and JD* get equal, unstarved quote slots.
  useEffect(() => {
    if (!connected) return;
    const timer = window.setInterval(() => {
      if (
        !aliveRef.current ||
        !connectedRef.current ||
        quoteBusyRef.current ||
        execRef.current ||
        activeRef.current ||
        activeIdsRef.current.size > 0 ||
        hardLockedRef.current ||
        coolingRef.current
      ) {
        return;
      }
      const now = Date.now();
      if (armedRef.current) maybeAutoRef.current();
      if (execRef.current) return;
      const total = QUANT_INTERLEAVED_SYMBOLS.length;
      // Pass 1: prioritize watched symbols with an active plan and no fresh quote (> 7.5s old)
      for (let step = 0; step < total; step += 1) {
        const idx = (quoteCursorRef.current + step) % total;
        const sym = QUANT_INTERLEAVED_SYMBOLS[idx];
        if (!watchedRef.current.has(sym)) continue;
        const plan = plansRef.current.get(sym);
        if (!plan) continue;
        const snap = quotesRef.current.get(sym);
        const lastAttempt = lastQuoteAttemptRef.current.get(sym) ?? 0;
        if (now - lastAttempt < 2_500) continue;
        if (!snap || snap.key !== plan.key || now - snap.fetchedAt > 7_500) {
          quoteCursorRef.current = (idx + 1) % total;
          requestQuoteRef.current(sym);
          return;
        }
      }
    }, 750);
    return () => window.clearInterval(timer);
  }, [connected]);

  useEffect(() => {
    if (previousConnectedRef.current && !connected) {
      setDemoModel(false);
      if (activeRef.current) {
        lockEngine(
          "Broker connection lost while a contract is open. Execution locked; refresh and reconcile before trading.",
        );
      } else {
        armedRef.current = false;
        setArmed(false);
        setPhase("Broker connection closed.");
      }
      teardownStreams();
      publishRows();
    }
    if (!previousConnectedRef.current && connected) {
      setPhase(
        "Scanning only. Review the price check or let the forward test run.",
      );
    }
    previousConnectedRef.current = connected;
  }, [connected, lockEngine, publishRows, teardownStreams]);

  useEffect(() => {
    if (
      previousAccountRef.current &&
      previousAccountRef.current !== accountId
    ) {
      armedRef.current = false;
      setArmed(false);

      setConfirmIntent(null);
      quotesRef.current.clear();
      if (activeRef.current)
        lockEngine(
          "Account changed while a contract is open. Execution locked; refresh and reconcile.",
        );
      publishRows();
    }
    previousAccountRef.current = accountId;
  }, [accountId, lockEngine, publishRows]);

  useEffect(() => {
    if (armed) maybeAutoRef.current();
  }, [armed, minEv]);

  useEffect(() => {
    if (!active && !executingSymbol) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [active, executingSymbol]);

  // Build Stochastic Cone target from either the live open position or the focused / best-EV scanner row
  const coneTarget = useMemo<StochasticConeInput | null>(() => {
    if (active) {
      const history = historiesRef.current.get(active.symbol) ?? [];
      const currentSpot =
        history.length > 0
          ? history[history.length - 1].quote
          : active.entrySpot;
      const activePlan = plansRef.current.get(active.symbol);
      return {
        symbol: active.symbol,
        family: quantFamily(active.symbol) ?? undefined,
        contract: active.contract,
        hlBarrier: Boolean(
          active.barrier &&
          (active.contract === "CALL" || active.contract === "PUT"),
        ),
        growthRate: activePlan?.growthRate ?? null,
        direction: active.direction,
        duration: active.duration,
        unit: active.unit,
        spot: currentSpot,
        entrySpot: active.entrySpot > 0 ? active.entrySpot : currentSpot,
        barrierOffset: active.barrierOffset,
        barrier: active.barrier,
        barrier2: active.barrier2,
        pipSize: active.pipSize,
        sigmaRealized: active.sigmaRealized,
        sigmaImplied: active.sigmaImplied,
        jumpHazardPct:
          quantFamily(active.symbol) === "jump"
            ? mertonJumpHazard(Math.max(1, active.remainingTicks)) * 100
            : null,
        remainingTicks: Math.max(1, active.remainingTicks),
        payout: active.payout,
        buyPrice: active.buyPrice,
        evPct: active.evPct,
        evPerSec: active.evPerSec,
        isLivePosition: true,
        recentSpots: history.slice(-24).map((t) => t.quote),
        bidTrajectory: active.bidHistory,
      };
    }

    const bestRow =
      rows.find(
        (r) =>
          r.symbol === focusedSymbol && r.spot !== null && r.contract !== null,
      ) ??
      rows.find((r) => r.evPct !== null && r.contract !== null) ??
      rows.find((r) => r.spot !== null);
    if (!bestRow || bestRow.spot === null) return null;

    const sym = bestRow.symbol;
    const plan = plansRef.current.get(sym);
    const snap = quotesRef.current.get(sym);
    const history = historiesRef.current.get(sym) ?? [];
    const vol = bayesianShrunkVolatility(
      history.map((t) => t.quote),
      sym,
    );
    const duration = plan?.duration ?? 12;
    const unit = plan?.unit ?? "t";
    const effTicks =
      unit === "t" ? duration : unit === "s" ? duration : duration * 60;
    const offset =
      plan?.barrierOffset ?? Math.max(0.1, vol.sigmaRealized * 3.2);
    return {
      symbol: sym,
      family: bestRow.family,
      contract: plan?.contract ?? "NOTOUCH",
      hlBarrier: plan?.hlBarrier ?? false,
      growthRate: plan?.growthRate ?? null,
      direction: plan?.direction ?? 0,
      duration,
      unit,
      spot: bestRow.spot,
      entrySpot: bestRow.spot,
      barrierOffset: offset,
      barrier: plan?.barrier ?? "+" + offset.toFixed(2),
      barrier2: plan?.barrier2 ?? null,
      pipSize: plan?.pipSize ?? 0.01,
      sigmaRealized: Math.max(1e-4, plan?.sigmaRealized ?? vol.sigmaRealized),
      sigmaImplied: snap?.sigmaImplied ?? null,
      jumpHazardPct:
        bestRow.family === "jump" ? mertonJumpHazard(effTicks) * 100 : null,
      remainingTicks: effTicks,
      payout: snap?.quote.payout ?? QUANT_MIN_STAKE * 1.85,
      buyPrice: snap?.quote.ask ?? QUANT_MIN_STAKE,
      evPct: snap?.evPct ?? null,
      evPerSec: snap?.evPerSec ?? null,
      isLivePosition: false,
      recentSpots: history.slice(-24).map((t) => t.quote),
      bidTrajectory: [],
    };
  }, [active, focusedSymbol, rows]);

  const currencyCode = currency || "USD";
  const gatePct = clamp(minEv, QUANT_MIN_EV_FLOOR, QUANT_MAX_EV_FLOOR);
  const effectiveCapturePct = clamp(
    capturePct,
    QUANT_CAPTURE_FLOOR,
    QUANT_CAPTURE_CEILING,
  );
  const totalSettled = wins + losses;
  const activeMaxProfit = active
    ? Math.max(0, active.payout - active.buyPrice)
    : 0;
  const isBreakoutContract = active
    ? active.contract === "ONETOUCH" || active.contract === "UPORDOWN"
    : false;
  const activeHarvestTarget = isBreakoutContract
    ? activeMaxProfit * QUANT_TRAILING_ARM_PCT
    : (activeMaxProfit * effectiveCapturePct) / 100;
  const activeProgress =
    active && activeHarvestTarget > 0
      ? clamp((active.unrealized / activeHarvestTarget) * 100, 0, 100)
      : 0;
  const phaseTone = hardLocked
    ? "border-danger/50 bg-danger/10 text-danger"
    : paused
      ? "border-amber-400/50 bg-amber-400/10 text-amber-200"
      : armed
        ? "border-accent/50 bg-accent/10 text-accent"
        : "border-line bg-ink/50 text-muted";
  const busy = executingSymbol !== null || active !== null || hardLocked;

  const disarm = () => {
    activity.current++;
    armedRef.current = false;
    setArmed(false);
    setPhase("Auto Trade off. Open contracts are still monitored.");
  };
  const freeze = busy || armed || !!confirmIntent;
  const blocked =
    fieldError ||
    lossCheck(
      pnl,
      sizingMode === "fixed" ? fixedStake : 0.35,
      stopLoss,
      takeProfit,
      totalSettled,
      maxTrades,
    );
  const liveQuotes = [...quotesRef.current.values()]
    .filter(
      (q) =>
        q.rule === rule &&
        watched.has(q.plan.symbol) &&
        clock - q.fetchedAt <= QUOTE_LIFE &&
        clock - (received.current.get(q.plan.symbol) ?? 0) <= 5000 &&
        plansRef.current.get(q.plan.symbol)?.key === q.key,
    )
    .sort((a, b) => b.evPct - a.evPct);
  const [pin, setPin] = useState("");
  const sample = liveQuotes.find((s) => s.plan.symbol === pin) ?? liveQuotes[0];
  const passing = liveQuotes.filter((q) => q.evPct >= gatePct).length;
  const field =
    "mt-1 block w-full min-w-0 rounded-lg border border-line bg-ink px-2 py-2.5 font-mono text-sm text-slate-100";
  const gated =
    !!blocked || paused || cooling || busy || armed || !!confirmIntent;
  const real = accountKind === "real";
  const demo = connected && accountKind === "demo" && !!accountId;
  function testOne(q: QuantQuoteSnapshot) {
    if (
      !demo ||
      gated ||
      q.evidence.n < MIN_WINDOWS ||
      sizingMode !== "fixed" ||
      q.stake !== fixedStake ||
      armedRef.current
    )
      return;
    const { plan, quote } = q;
    const terms = [
      plan.symbol,
      plan.contract,
      plan.duration + plan.unit,
      plan.barrier,
      plan.barrier2,
    ]
      .filter(Boolean)
      .join(" ");
    if (
      !window.confirm(
        "Send ONE test order on demo account " +
          accountId +
          "?\n\n" +
          terms +
          "\nStake " +
          money(quote.ask) +
          " · gross payout " +
          money(quote.payout) +
          "\nEstimated EV " +
          q.evPct.toFixed(1) +
          "%. This test ignores the minimum EV. It can lose the full virtual stake and counts toward session limits. Auto Trade stays off.",
      )
    )
      return;
    if (
      quotesRef.current.get(plan.symbol) !== q ||
      Date.now() - q.fetchedAt > QUOTE_LIFE
    ) {
      setPhase("Test quote expired. Review the new price.");
      return;
    }
    void executePlan(plan.symbol, "demoTest", {
      kind: "execute",
      symbol: plan.symbol,
      key: q.key,
      ask: quote.ask,
      payout: quote.payout,
    });
  }
  return (
    <div className="min-h-full max-w-full overflow-x-hidden p-3 text-sm text-slate-200 sm:p-5">
      <div className="mx-auto max-w-6xl min-w-0 space-y-3">
        <header className="flex flex-wrap items-center gap-2 justify-between">
          <div>
            <p className="text-[10px] uppercase tracking-widest text-teal-300">
              Options
            </p>
            <h1 className="text-xl font-semibold text-white sm:text-2xl">
              THE QUANT DESK
            </h1>
          </div>
          {connected ? (
            <div className="flex items-center gap-2">
              <select
                aria-label="Account"
                value={accountId}
                disabled={freeze}
                onChange={(e) => onAccountChange(e.target.value)}
                className={
                  "max-w-[190px] rounded-lg bg-panel p-2 text-xs " +
                  (real ? "text-rose-200" : "text-teal-200")
                }
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.kind.toUpperCase()} · {a.id} · {a.currency}
                  </option>
                ))}
              </select>
              <span className="text-xs font-mono">
                {balance?.toFixed(2)} {currencyCode}
              </span>
            </div>
          ) : (
            <span className="text-xs rounded-full border border-line px-3 py-1">
              Preview
            </span>
          )}
        </header>
        <div className="grid gap-3 items-start lg:grid-cols-2">
          <section className="min-w-0 bg-panel border border-line rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-semibold text-base">Trade setup</h2>
              <span className="text-xs text-muted">
                {connected
                  ? rows.filter((r) => r.ready && r.watched).length +
                    " / " +
                    watched.size +
                    " markets ready"
                  : "Auto off"}
              </span>
            </div>
            <fieldset
              disabled={freeze}
              className="space-y-3 min-w-0 disabled:opacity-70"
            >
              <div className="grid grid-cols-2 gap-3 text-xs">
                {[
                  sizingMode === "fixed" ? "Base stake" : "Stake ceiling",
                  "Stop loss",
                  "Take profit",
                ].map((title, i) => (
                  <label key={i}>
                    {title} <span className="text-muted">USD</span>
                    <input
                      inputMode="decimal"
                      autoComplete="off"
                      className={field}
                      value={fields[i]}
                      onChange={(e) => updateField(i, e.target.value)}
                    />
                  </label>
                ))}
                <label>
                  Maximum trades
                  <select
                    value={maxTrades}
                    className={field}
                    onChange={(e) => setMaxTrades(+e.target.value)}
                  >
                    {[1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20, 30, 50].map(
                      (n) => (
                        <option key={n}>{n}</option>
                      ),
                    )}
                  </select>
                </label>
              </div>
              {demo && (
                <div className="space-y-2">
                  <div
                    role="group"
                    aria-label="Demo entry rule"
                    className="grid grid-cols-2 gap-1 bg-ink p-1 rounded-lg"
                  >
                    {(["strict", "demoModel"] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        aria-pressed={rule === mode}
                        onClick={() => {
                          if (rule === mode || freeze) return;
                          activity.current++;
                          invalidate();
                          setDemoModel(mode === "demoModel");
                          setPhase(
                            mode === "demoModel"
                              ? "Demo model selected. Auto Trade is off."
                              : "Strict checks selected. Auto Trade is off.",
                          );
                        }}
                        className={
                          "text-xs font-semibold rounded-md p-2 " +
                          (rule === mode
                            ? "bg-teal-300 text-slate-950"
                            : "text-slate-300")
                        }
                      >
                        {mode === "strict" ? "Strict" : "Demo model"}
                      </button>
                    ))}
                  </div>
                  <p className="text-xs leading-5 text-slate-300">
                    {rule === "strict"
                      ? "Strict uses the lower of the model and the historical estimate. Demo model tests the signal on virtual funds."
                      : "Virtual funds only. Older results are shown for comparison. Entry uses the model minus " +
                        stress +
                        " percentage points and still requires 40 older windows."}
                  </p>
                </div>
              )}
              <div className="flex gap-3 items-center">
                <label className="block w-32 shrink-0 text-xs">
                  Minimum EV
                  <select
                    className={field}
                    value={minEv}
                    onChange={(e) => {
                      minEvRef.current = +e.target.value;
                      setMinEv(+e.target.value);
                      invalidate();
                    }}
                  >
                    {Array.from({ length: 19 }, (_, i) => i + 2).map((n) => (
                      <option key={n} value={n}>
                        {n}%
                      </option>
                    ))}
                  </select>
                </label>

                <p className="text-xs leading-5 text-slate-300">
                  Requires +{gatePct}% estimated return under the selected rule.
                  Pause Auto Trade to edit.
                </p>
              </div>
              <details>
                <summary className="cursor-pointer text-teal-200 py-1">
                  Advanced settings ·{" "}
                  {horizonMode === "auto"
                    ? "Auto-Horizon Optimizer"
                    : horizonMode}{" "}
                  · +{gatePct}%
                </summary>
                <div className="mt-2 text-xs grid grid-cols-2 gap-3">
                  <label>
                    Duration
                    <select
                      value={horizonMode}
                      className={field}
                      onChange={(e) =>
                        applyHorizonMode(e.target.value as QuantHorizonMode)
                      }
                    >
                      {QUANT_HORIZON_MODES.map((m) => (
                        <option key={m}>{m}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Extra stress
                    <select
                      value={stress}
                      className={field}
                      onChange={(e) => {
                        invalidate();
                        setStress(+e.target.value);
                      }}
                    >
                      {[0, 1, 2, 3, 5, 8, 10].map((n) => (
                        <option key={n} value={n}>
                          {n} points
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Sizing
                    <select
                      value={sizingMode}
                      className={field}
                      onChange={(e) => {
                        setSizingMode(
                          e.target.value === "fixed" ? "fixed" : "kelly",
                        );
                        invalidate();
                      }}
                    >
                      <option value="fixed">Fixed</option>
                      <option value="kelly">¼ Kelly</option>
                    </select>
                  </label>
                </div>
                <p className="text-xs text-muted my-2">
                  {sizingMode === "fixed"
                    ? "The stake stays fixed after wins and losses."
                    : "Quarter Kelly starts at $0.35 and can scale after $0.50 in session profit, up to your ceiling."}{" "}
                  The checked probability must clear the selected return on a
                  fresh quote.
                </p>
                <div className="border-t border-line pt-3">
                  <label className="flex items-center justify-between gap-2 text-[10px] text-slate-200">
                    <span>Asymmetric early exit</span>
                    <input
                      type="checkbox"
                      checked={earlyExit}
                      onChange={(event) => setEarlyExit(event.target.checked)}
                      className="h-3.5 w-3.5 accent-emerald-400"
                    />
                  </label>
                  <div className="mt-2 flex items-center gap-2">
                    <label
                      htmlFor="quant-capture"
                      className="text-[9px] text-muted"
                    >
                      Theta capture
                    </label>
                    <input
                      id="quant-capture"
                      type="number"
                      min={QUANT_CAPTURE_FLOOR}
                      max={QUANT_CAPTURE_CEILING}
                      step={1}
                      value={capturePct}
                      disabled={!earlyExit}
                      onChange={(event) => {
                        const next = Number(event.target.value);
                        if (Number.isFinite(next)) setCapturePct(next);
                      }}
                      onBlur={() =>
                        setCapturePct(
                          clamp(
                            capturePct,
                            QUANT_CAPTURE_FLOOR,
                            QUANT_CAPTURE_CEILING,
                          ),
                        )
                      }
                      className="w-20 rounded border border-line bg-ink px-2 py-1 font-mono text-[10px] text-slate-100 outline-none focus:border-accent/60 disabled:opacity-40"
                    />
                    <span className="text-[9px] text-muted">
                      % of max net profit
                    </span>
                  </div>
                  <p className="mt-1 text-[9px] leading-relaxed text-muted">
                    The capture rate applies to No Touch and Stays Between.
                    Touch and Goes Outside trail once profit reaches 35% of
                    maximum.
                  </p>
                </div>
              </details>
            </fieldset>
            <p className="text-xs leading-5 text-slate-300">
              Auto Trade skips quotes below the minimum. Leaving this page or
              switching accounts resets the session.
            </p>
            {connected && real && (
              <p className="text-xs text-rose-200">
                Real funds at risk. Review every start or manual order.
                Switching tabs pauses new orders.
              </p>
            )}
            <div className="flex gap-2">
              <button
                disabled={connected && !armed && (gated || !watched.size)}
                onClick={armed ? disarm : requestArm}
                className={
                  "flex-1 rounded-lg px-2 py-3 font-semibold disabled:opacity-40 " +
                  (armed
                    ? "bg-rose-700 text-white"
                    : "bg-teal-300 text-slate-950")
                }
              >
                {!connected
                  ? "Connect to Deriv"
                  : armed
                    ? "Pause Auto Trade"
                    : real
                      ? "Review real Auto Trade"
                      : rule === "demoModel"
                        ? "Start Demo Auto Trade"
                        : "Start Auto Trade"}
              </button>
              <button
                disabled={freeze}
                className="rounded-lg border border-slate-600 px-3 disabled:opacity-40"
                onClick={() => {
                  if (
                    !audit.length ||
                    window.confirm(
                      "Clear settled results and restart limits? Export your audit first.",
                    )
                  )
                    resetSession();
                }}
              >
                Reset
              </button>
            </div>
            <p
              role="status"
              className={
                "rounded-lg text-xs leading-5 border px-3 py-2 " + phaseTone
              }
            >
              {hardLocked || paused
                ? phase
                : blocked ||
                  (!connected
                    ? "Connect to scan without buying. Adjust the price check example below."
                    : !watched.size
                      ? "Select a market in the scanner."
                      : phase)}
            </p>
            {connected && (
              <ScanSummary
                stats={stats.current}
                feeds={
                  [...watched].filter(
                    (sym) => clock - (received.current.get(sym) ?? 0) <= 5000,
                  ).length
                }
                watched={watched.size}
                signals={
                  rows.filter((r) => r.watched && r.regime !== null).length
                }
                plans={plansRef.current.size}
                fresh={liveQuotes.length}
                passing={passing}
                gate={gatePct}
                armed={armed}
                busy={busy || paused || cooling || !!blocked || !!confirmIntent}
                feedError={
                  rows
                    .filter((r) => r.watched)
                    .map((r) => r.contractError || r.historyError)
                    .find(Boolean) ?? ""
                }
              />
            )}
          </section>
          <div className="min-w-0 space-y-3">
            <section className="space-y-3 rounded-xl border border-line p-4 bg-panel">
              <div className="flex justify-between items-center">
                <h2 className="text-base font-semibold">Session</h2>
                <span className="text-xs text-teal-200">
                  {active ? "Position open" : armed ? "Auto on" : "Auto off"}
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-lg bg-ink p-3">
                {[
                  ["Net P&L", money(pnl)],
                  ["Trades", totalSettled + " / " + maxTrades],
                  [
                    "To target",
                    fieldError ? "—" : money(Math.max(0, takeProfit - pnl)),
                  ],
                  [
                    "Loss room",
                    fieldError ? "—" : money(Math.max(0, stopLoss + pnl)),
                  ],
                ].map(([a, b]) => (
                  <div key={a}>
                    <p className="text-xs text-muted">{a}</p>
                    <p className="text-lg font-semibold tabular-nums">{b}</p>
                  </div>
                ))}
              </div>
              <p className="text-xs text-slate-300">
                {wins}W / {losses}L · {passing} of {liveQuotes.length} fresh
                quotes pass {quoteScanning ? "· updating" : ""}
              </p>
            </section>
            <ReviewQuote
              sample={sample}
              connected={connected}
              min={gatePct}
              stress={stress}
            />
            {demo &&
              sample &&
              sample.evPct < gatePct &&
              sample.evidence.n >= MIN_WINDOWS &&
              !armed && (
                <div className="p-3 rounded-xl border border-line bg-panel text-xs leading-5 text-slate-300">
                  <p>
                    Check order execution with virtual funds. This one-off test
                    ignores minimum EV and counts toward your session limits.
                  </p>
                  <button
                    type="button"
                    className="mt-2 rounded-lg border border-slate-500 w-full p-2 text-slate-100 disabled:opacity-40"
                    disabled={
                      gated ||
                      sizingMode !== "fixed" ||
                      sample.stake !== fixedStake
                    }
                    onClick={() => testOne(sample)}
                  >
                    {sizingMode !== "fixed"
                      ? "Select fixed stake for a test"
                      : "Test one demo order · " + money(sample.stake)}
                  </button>
                </div>
              )}
            {sample && (
              <div className="flex gap-2">
                <select
                  aria-label="Inspect quote"
                  className="bg-panel rounded-lg p-2 text-xs"
                  value={
                    liveQuotes.some((q) => q.plan.symbol === pin) ? pin : ""
                  }
                  onChange={(e) => {
                    setPin(e.target.value);
                    if (e.target.value) setFocusedSymbol(e.target.value);
                  }}
                >
                  <option value="">Best checked</option>
                  {liveQuotes.map((q) => (
                    <option key={q.plan.symbol}>{q.plan.symbol}</option>
                  ))}
                </select>
                <button
                  disabled={gated || sample.evPct < gatePct}
                  onClick={() => requestExecute(sample.plan.symbol)}
                  className="flex-1 border border-teal-500 rounded-lg p-2 text-teal-200 disabled:opacity-40"
                >
                  {real ? "Review" : "Trade once"} · {sample.plan.symbol}
                </button>
              </div>
            )}
          </div>
        </div>
        {hardLocked ? (
          <div className="rounded-lg border border-danger/60 bg-danger/10 p-3 text-[11px] leading-relaxed text-danger">
            <p className="font-semibold">EXECUTION HARD-LOCKED</p>
            <p className="mt-0.5">
              Refresh the page, reconcile the Deriv contract ledger, then start
              a fresh session. Do not retry a buy blindly.
            </p>
          </div>
        ) : null}
        {active && (
          <>
            {" "}
            <section className="min-w-0 rounded-lg border border-line bg-panel/60">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-3">
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold tracking-tight text-slate-100">
                    Open Position / Asymmetric Exit Engine
                  </h2>
                  <p className="mt-0.5 text-[10px] text-muted">
                    NOTOUCH/RANGE harvests at +{effectiveCapturePct}% capture;
                    ONETOUCH/UPORDOWN arms a Trailing Peak-Floor Lock at +35%.
                    Final-tick guard blocks sells at ≤1t / ≤2s.
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <span
                    className={
                      "rounded border px-2 py-1 text-[8px] font-semibold tracking-wide " +
                      (earlyExit
                        ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-200"
                        : "border-line bg-ink text-muted")
                    }
                  >
                    {earlyExit ? "ASYMMETRIC EXIT ON" : "HOLD TO EXPIRY"}
                  </span>
                  {active ? (
                    <span className="rounded border border-accent/40 bg-accent/10 px-2 py-1 font-mono text-[8px] text-accent">
                      #{active.id}
                    </span>
                  ) : null}
                </div>
              </div>
              {active ? (
                <div className="space-y-3 p-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-mono text-sm font-semibold text-slate-100">
                        {active.symbol}{" "}
                        <span className="text-muted">
                          {active.contract} ·{" "}
                          {formatQuantDuration(active.duration, active.unit)} ·
                          rem{" "}
                          {active.unit === "t"
                            ? active.remainingTicks + "t"
                            : Math.ceil(active.remainingSeconds) + "s"}
                        </span>
                      </p>
                      <p className="mt-0.5 text-[9px] text-muted">
                        {active.regimeLabel} · P<sub>checked</sub>{" "}
                        {(active.pRealized * 100).toFixed(1)}% / P<sub>imp</sub>{" "}
                        {(active.pImplied * 100).toFixed(1)}% · peak bid +$
                        {active.peakBidProfit.toFixed(2)}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-1.5 text-[8px]">
                      <span
                        className={
                          "rounded border px-2 py-1 font-semibold " +
                          (active.remainingTicks <= 1 ||
                          active.remainingSeconds <= 2
                            ? "border-amber-400/40 bg-amber-400/10 text-amber-200"
                            : active.isValidToSell
                              ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-200"
                              : "border-line bg-ink text-muted")
                        }
                      >
                        {active.remainingTicks <= 1 ||
                        active.remainingSeconds <= 2
                          ? "FINAL-TICK GUARD"
                          : active.isValidToSell
                            ? "SELLABLE"
                            : "HOLDING"}
                      </span>
                      {active.sellInFlight ? (
                        <span className="rounded border border-amber-400/40 bg-amber-400/10 px-2 py-1 text-amber-200">
                          SELL SENT
                        </span>
                      ) : null}
                      {active.sellAcknowledged ? (
                        <span className="rounded border border-emerald-400/40 bg-emerald-400/10 px-2 py-1 text-emerald-200">
                          EARLY FILL
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                    <Stat
                      label="Stake / buy"
                      value={active.buyPrice.toFixed(2) + " " + currencyCode}
                    />
                    <Stat
                      label="Payout"
                      value={active.payout.toFixed(2) + " " + currencyCode}
                    />
                    <Stat
                      label="Live bid"
                      value={
                        active.bidPrice > 0 ? active.bidPrice.toFixed(3) : "—"
                      }
                    />
                    <Stat
                      label="Unrealized"
                      value={
                        (active.unrealized >= 0 ? "+" : "") +
                        active.unrealized.toFixed(2)
                      }
                      tone={
                        active.unrealized >= 0 ? "text-accent" : "text-danger"
                      }
                    />
                    <Stat label="Max net" value={activeMaxProfit.toFixed(2)} />
                    <Stat
                      label={
                        isBreakoutContract
                          ? "Trail arm (+35%)"
                          : "Harvest (+" + effectiveCapturePct + "%)"
                      }
                      value={activeHarvestTarget.toFixed(2)}
                    />
                  </div>
                  <div>
                    <div className="mb-1 flex items-center justify-between text-[9px] text-muted">
                      <span>
                        {isBreakoutContract
                          ? "Breakout runner progress (Trailing Peak-Floor Lock)"
                          : "Theta-harvest bid progress to " +
                            effectiveCapturePct +
                            "% capture"}
                      </span>
                      <span className="font-mono">
                        {activeProgress.toFixed(0)}%
                      </span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-ink">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-accent transition-all"
                        style={{ width: activeProgress.toFixed(1) + "%" }}
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-line bg-ink/50 px-2.5 py-2 text-[9px] text-muted">
                    <span>
                      Opened {new Date(active.openedAt).toLocaleTimeString()} ·
                      barrier{" "}
                      {active.barrier && active.barrier2
                        ? active.barrier + " / " + active.barrier2
                        : (active.barrier ?? "none")}
                    </span>
                    <span className="font-mono">
                      EV +{active.evPct.toFixed(1)}%
                    </span>
                  </div>
                </div>
              ) : (
                <div className="p-4">
                  <p className="rounded border border-dashed border-line bg-ink/30 px-3 py-5 text-center text-[11px] text-muted">
                    No open quant position. The solver stays flat while scanning
                    5t–20t &amp; 15s–60s horizons for +EV setups.
                  </p>
                </div>
              )}
            </section>
          </>
        )}
        <QuantReview
          paper={paper}
          pending={trials.current.size}
          gaps={gaps}
          clear={() => {
            trials.current.clear();
            setPaper([]);
            setGaps(0);
          }}
        />
        <QuantRegimeScanner
          rows={rows.map((r) => {
            const q = quotesRef.current.get(r.symbol);
            return !q ||
              clock - q.fetchedAt > QUOTE_LIFE ||
              clock - (received.current.get(r.symbol) ?? 0) > 5000
              ? {
                  ...r,
                  pRealized: null,
                  pImplied: null,
                  evPct: null,
                  evPerSec: null,
                  quoteAgeMs: null,
                }
              : r;
          })}
          minEv={gatePct}
          busy={freeze || !!blocked || cooling}
          armed={armed}
          paused={paused}
          connected={connected}
          executingSymbol={executingSymbol}
          selectedSymbol={active ? active.symbol : focusedSymbol}
          jdTrades={jdRounds}
          totalTrades={jdRounds + volRounds}
          onSelectSymbol={(s) => {
            setPin(s);
            setFocusedSymbol(s);
          }}
          onExecute={requestExecute}
          onToggle={toggleWatch}
        />
        <details className="rounded-xl border border-line bg-panel p-3">
          <summary className="text-teal-200 cursor-pointer">
            Stochastic Probability Cone · {active?.symbol ?? focusedSymbol}
          </summary>
          <QuantStochasticCone target={coneTarget} currency={currencyCode} />
        </details>
        <section className="min-w-0 rounded-lg border border-line bg-panel/60">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-3">
            <div>
              <h2 className="text-sm font-semibold tracking-tight text-slate-100">
                Trade Audit Log
              </h2>
              <p className="mt-0.5 text-[10px] text-muted">
                Settled outcomes only (
                <span className="font-mono">is_sold = 1</span>). Exact net
                P&amp;L from settled proceeds minus buy price.{" "}
                {demo
                  ? "DEMO TEST marks a connection test. DEMO MODEL marks a model entry. Both count toward session totals."
                  : ""}
              </p>
            </div>
            <button
              type="button"
              onClick={exportAudit}
              className="rounded border border-line px-2.5 py-1.5 text-[9px] font-semibold text-slate-200 hover:bg-ink"
            >
              Export CSV
            </button>
          </div>
          <div className="overflow-x-auto p-2">
            <table className="w-full min-w-[820px] border-separate border-spacing-y-1 text-left text-[10px]">
              <thead className="text-[8px] uppercase tracking-widest text-muted">
                <tr>
                  <th className="px-2 py-1">Timestamp</th>
                  <th className="px-2 py-1">Symbol</th>
                  <th className="px-2 py-1">Regime</th>
                  <th className="px-2 py-1">Contract</th>
                  <th className="px-2 py-1">
                    P<sub>checked</sub> / P<sub>implied</sub>
                  </th>
                  <th className="px-2 py-1">EV %</th>
                  <th className="px-2 py-1">Stake</th>
                  <th className="px-2 py-1">Exit Mode</th>
                  <th className="px-2 py-1 text-right">Net P&amp;L</th>
                </tr>
              </thead>
              <tbody>
                {audit.length === 0 ? (
                  <tr>
                    <td
                      colSpan={9}
                      className="rounded border border-dashed border-line px-3 py-6 text-center text-[10px] text-muted"
                    >
                      No settled quant trades yet. Audit rows appear only after
                      sold confirmation.
                    </td>
                  </tr>
                ) : (
                  audit.map((row, index) => (
                    <tr
                      key={row.at + "-" + row.symbol + "-" + index}
                      className="bg-ink/40"
                    >
                      <td className="rounded-l border-y border-l border-line px-2 py-2 font-mono text-[9px] text-muted">
                        {new Date(row.at).toLocaleString()}
                      </td>
                      <td className="border-y border-line px-2 py-2 font-mono text-slate-100">
                        {row.symbol}
                      </td>
                      <td className="border-y border-line px-2 py-2">
                        <span className="rounded border border-line bg-ink px-1.5 py-0.5 text-[8px] text-slate-200">
                          {row.regime}
                        </span>
                      </td>
                      <td className="border-y border-line px-2 py-2 font-mono text-slate-200">
                        {row.contract}
                      </td>
                      <td className="border-y border-line px-2 py-2 font-mono text-slate-200">
                        {row.pRealized.toFixed(3)} / {row.pImplied.toFixed(3)}
                      </td>
                      <td className="border-y border-line px-2 py-2">
                        <span
                          className={
                            "rounded border px-1.5 py-0.5 font-mono text-[9px] " +
                            (row.evPct >= 0
                              ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-200"
                              : "border-danger/40 bg-danger/10 text-danger")
                          }
                        >
                          {row.evPct.toFixed(1)}%
                        </span>
                      </td>
                      <td className="border-y border-line px-2 py-2 font-mono text-slate-200">
                        {row.stake.toFixed(2)}
                      </td>
                      <td className="border-y border-line px-2 py-2">
                        <span
                          className={
                            "rounded border px-1.5 py-0.5 text-[8px] " +
                            (row.exitMode === "EARLY SELL"
                              ? "border-accent/40 bg-accent/10 text-accent"
                              : "border-line bg-ink text-muted")
                          }
                        >
                          {row.exitMode}
                        </span>
                      </td>
                      <td
                        className={
                          "rounded-r border-y border-r border-line px-2 py-2 text-right font-mono font-semibold " +
                          (row.net >= 0 ? "text-accent" : "text-danger")
                        }
                      >
                        {row.net >= 0 ? "+" : ""}
                        {row.net.toFixed(2)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
        <p className="text-xs text-muted">
          Estimates are for expiry. An early sale changes your return. No
          positive edge has been established.
        </p>
      </div>
      <Modal
        open={confirmIntent !== null}
        title={
          confirmIntent?.kind === "arm"
            ? "Confirm real-money arming"
            : "Confirm real-money execution"
        }
        onClose={() => {
          setConfirmIntent(null);
          setConfirmChecked(false);
        }}
      >
        {confirmIntent ? (
          <div className="mt-3 space-y-3 text-[11px] leading-relaxed text-slate-300">
            <p className="rounded border border-danger/40 bg-danger/10 px-3 py-2 text-danger">
              This action can spend real funds on account{" "}
              <span className="font-mono">{accountId}</span>.
            </p>
            <p>
              {confirmIntent.kind === "arm"
                ? "Up to " +
                  (maxTrades - totalSettled) +
                  " additional orders with Auto Trade."
                : "One manual order."}{" "}
              {sizingMode === "fixed" ? "Stake" : "Stake ceiling"}{" "}
              {money(fixedStake)}. Session stop loss {money(stopLoss)} · take
              profit {money(takeProfit)}. Current net {money(pnl)}.
            </p>
            {confirmIntent.kind === "execute" && (
              <p className="break-words font-mono">
                {confirmIntent.key} · Reviewed price{" "}
                {money(confirmIntent.ask ?? 0)} for{" "}
                {money(confirmIntent.payout ?? 0)} total payout. A smaller stake
                must keep or improve the payout ratio.
              </p>
            )}
            <label className="flex items-start gap-2 rounded border border-line bg-ink/40 px-3 py-2">
              <input
                type="checkbox"
                checked={confirmChecked}
                onChange={(event) => setConfirmChecked(event.target.checked)}
                className="mt-0.5 h-3.5 w-3.5 accent-red-400"
              />
              <span>
                I understand this is{" "}
                <span className="font-semibold text-danger">real money</span>,
                that model edge is an estimate, and that contracts can expire
                worthless.
              </span>
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setConfirmIntent(null);
                  setConfirmChecked(false);
                }}
                className="rounded border border-line px-3 py-1.5 text-[10px] text-muted hover:text-slate-100"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmReal}
                disabled={!confirmChecked}
                className="rounded bg-danger px-3 py-1.5 text-[10px] font-semibold text-ink hover:bg-danger/90 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Confirm {confirmIntent.kind === "arm" ? "Arming" : "Execution"}
              </button>
            </div>
          </div>
        ) : null}
      </Modal>

      <SessionAdvisorModal
        open={advisor !== null}
        state={advisor}
        currency={currencyCode}
        variant="quant"
        onDismiss={() => setAdvisor(null)}
        onReset={resetSession}
      />
    </div>
  );
}
