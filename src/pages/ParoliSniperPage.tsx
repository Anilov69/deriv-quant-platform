import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { DerivError } from "@/deriv";
import type { Account, DerivSession, Quote, SymbolInfo, Tick } from "@/deriv";
import MultiSymbolRadarGrid from "@/components/MultiSymbolRadarGrid";
import type { BurstView, RadarCardView } from "@/components/MultiSymbolRadarGrid";
import SessionAdvisorModal from "@/components/SessionAdvisorModal";
import type { SessionAdvisorMode, SessionAdvisorState } from "@/components/SessionAdvisorModal";
import {
  OUTCOME_LABEL,
  PAROLI_COOLDOWN_MS,
  PAROLI_DEFAULT_CENTER,
  PAROLI_DEFAULT_CLUSTER,
  PAROLI_DEFAULT_MODE,
  PAROLI_DEFAULT_REINVEST_PCT,
  PAROLI_DEFAULT_STAKE,
  PAROLI_DEFAULT_STEPS,
  PAROLI_DEFAULT_TIER,
  PAROLI_MAX_CENTER,
  PAROLI_MAX_CLUSTER,
  PAROLI_MAX_THRESHOLD,
  PAROLI_MIN_CENTER,
  PAROLI_MIN_CLUSTER,
  PAROLI_MIN_STAKE,
  PAROLI_MIN_THRESHOLD,
  PAROLI_SL_MULTIPLE,
  PAROLI_TOUCH_MIN_MULTIPLE,
  PAROLI_TP_MULTIPLE,
  PROGRESSION_HINT,
  PROGRESSION_LABEL,
  PROGRESSION_MODES,
  STEP1_TIERS,
  TIER_DEFAULT_THRESHOLD,
  TIER_MULTIPLE,
  TIER_VIG_PCT,
  advanceCluster,
  advanceDrought,
  advanceTierDrought,
  buildModePlan,
  clamp,
  clampCenter,
  clampCluster,
  clampReinvestPct,
  clampStakeForTier,
  clampThreshold,
  computeSettledBurstPnl,
  crossPhysicsStakeSplit,
  cushionStakeSplit,
  decimalsFromPip,
  digitFromQuote,
  digitStreamQuality,
  droughtForTier,
  emptyCluster,
  emptyDrought,
  emptyTierDrought,
  evaluateMomentumRegime,
  findTrigger,
  formatTouchBarrier,
  houseMoneyFreeRolls,
  inspectSymbolImpulse,
  manualTail,
  modeAllowsThirdStep,
  modeSteps,
  outcomeTone,
  parachuteRollBudget,
  pickStep2Trigger,
  quotesAtr15,
  resolveActiveTier,
  round2,
  sanitizeDigitBarrier,
  sanitizeTouchOffset,
  seedClusters,
  seedDroughts,
  seedTierDroughts,
  step1LegRequest,
  step2Requests,
  step3Requests,
  tierBarriers,
  tierTailLabel,
  tierTailShort,
  triCushionStakeSplit,
} from "@/utils/paroliMath";
import type {
  ClusterState,
  DroughtState,
  FeedMeta,
  LegRequest,
  ParoliDirection,
  ParoliOutcome,
  ParoliTail,
  ProgressionMode,
  RadarDrought,
  Step1Tier,
  Step2RadarCard,
  Step2Regime,
  Step2Trigger,
  TierDroughtState,
} from "@/utils/paroliMath";

const HZ_SYMBOLS = ["1HZ10V", "1HZ25V", "1HZ50V", "1HZ75V", "1HZ100V"] as const;
const JUMP_SYMBOLS = ["JD10", "JD25", "JD50", "JD75", "JD100"] as const;
const SETTLEMENT_TIMEOUT_MS = 45000;
const PREVIEW_REFRESH_MS = 15000;
const FEED_STAGGER_MS = 370;

type StepResult = "WIN" | "LOSS" | "PARTIAL" | "ABORT" | "-";
type ConfirmIntent = { kind: "arm" } | { kind: "snipe"; symbol: string };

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
}

interface CardState extends DroughtState, TierDroughtState, ClusterState {
  quote: number | null;
  digit: number | null;
  decimals: number;
  entropy: number;
  repeatRate: number;
  sampleCount: number;
  cleanDispersion: boolean;
  ready: boolean;
  streaming: boolean;
  overAvailable: boolean;
  underAvailable: boolean;
  shared: boolean;
  error: string | null;
}

interface SeedBuffer {
  token: number;
  ticks: Array<{ epoch: number; quote: number; digit: number }>;
}

interface BurstLeg {
  step: number;
  stake: number;
  payout: number;
  contractId: number;
  watchId: string;
  profit: number;
  status: "open" | "won" | "lost";
  contract: LegRequest["contract"];
  barrier: string;
  symbol: string;
  collected: number;
  settledPayload?: ContractPayload;
}

interface ActiveBurst {
  id: number;
  mode: ProgressionMode;
  tier: Step1Tier;
  step2Regime: Step2Regime;
  parachuteShield: boolean;
  radarHopping: boolean;
  symbol: string;
  tail: ParoliTail;
  triggerDrought: number;
  totalSteps: number;
  reinvestPct: number;
  baseStake: number;
  multiple: number;
  startedAt: number;
  step: number;
  stepStake: number;
  stepPayout: number;
  legs: BurstLeg[];
  armedStep2: boolean;
  step2Symbol: string | null;
  step2Kind: Step2Trigger["kind"] | null;
  step2Metric: number;
}

interface BurstRow {
  id: number;
  time: number;
  mode: ProgressionMode;
  tier: Step1Tier;
  step2Regime: Step2Regime;
  symbol: string;
  tail: ParoliTail;
  triggerDrought: number;
  step2Symbol: string | null;
  step2Contract: string | null;
  stepResults: StepResult[];
  outcome: ParoliOutcome;
  maxRisk: number;
  profit: number;
}

interface Preview {
  multiple: number;
}

interface ContractPayload {
  contract_id?: unknown;
  is_sold?: unknown;
  buy_price?: unknown;
  profit?: unknown;
  status?: unknown;
  sell_price?: unknown;
  payout?: unknown;
}

interface SettlementWaiter {
  resolve: (payload: unknown) => void;
  timer: number;
}

const inputClass =
  "w-full rounded border border-line bg-ink px-2 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-accent disabled:opacity-50";

function Field({ label, children }: { label: string; children: ReactNode }): ReactElement {
  return (
    <label className="min-w-0 text-[10px] text-muted">
      {label}
      <span className="mt-1 block">{children}</span>
    </label>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }): ReactElement {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 sm:p-4" role="presentation">
      <div role="dialog" aria-modal="true" aria-label={title} className="w-full max-w-lg rounded-lg border border-line bg-panel p-4 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-sm font-semibold tracking-tight text-slate-100">{title}</h2>
          <button type="button" onClick={onClose} className="rounded border border-line px-2 py-1 text-xs text-muted hover:text-slate-100">
            Close
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function emptyCard(_symbol: string, _name: string, decimals: number): CardState {
  return {
    ...emptyDrought(),
    ...emptyTierDrought(),
    ...emptyCluster(),
    quote: null,
    digit: null,
    decimals,
    entropy: 3.25,
    repeatRate: 0.1,
    sampleCount: 0,
    cleanDispersion: true,
    ready: false,
    streaming: false,
    overAvailable: true,
    underAvailable: true,
    shared: false,
    error: null,
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAlreadySubscribed(error: unknown): boolean {
  const code = error instanceof DerivError ? error.code : String((error as { code?: unknown } | null)?.code ?? "");
  return code.toLowerCase().includes("alreadysubscribed") || errorText(error).toLowerCase().includes("already subscribed");
}

function isSold(payload: ContractPayload): boolean {
  return Number(payload.is_sold) === 1 || payload.is_sold === true || String(payload.is_sold) === "1";
}

function asContract(raw: unknown): ContractPayload {
  return typeof raw === "object" && raw !== null ? (raw as ContractPayload) : {};
}

function phaseTone(phase: string): string {
  const text = phase.toLowerCase();
  if (text.includes("timeout") || text.includes("error") || text.includes("rejected") || text.includes("failed") || text.includes("locked")) {
    return "border-danger/50 bg-danger/10 text-danger";
  }
  if (text.includes("burst") || text.includes("jackpot") || text.includes("smash") || text.includes("cushion")) {
    return "border-emerald-400/50 bg-emerald-400/10 text-emerald-200";
  }
  if (text.includes("cooldown") || text.includes("paused") || text.includes("cooling")) {
    return "border-amber-400/50 bg-amber-400/10 text-amber-200";
  }
  return "border-line bg-ink/60 text-muted";
}

function signedMoney(value: number, currency: string): string {
  return (value >= 0 ? "+$" : "-$") + Math.abs(value).toFixed(2) + " " + currency;
}

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

function contractLabel(contract: LegRequest["contract"], barrier: string): string {
  if (contract === "ONETOUCH") return "ONETOUCH" + (barrier ? " (" + barrier + ")" : "");
  return (contract === "DIGITOVER" ? "Over " : "Under ") + barrier;
}

function crossMomentumTarget(
  symbols: readonly string[],
  cards: Record<string, CardState>,
  cache: Record<string, number[]>,
  fallback: string,
): { symbol: string; atr15: number; direction: 1 | -1; offset: number; decimals: number; pipSize: number } {
  let bestSymbol = fallback;
  let bestRatio = 0;
  let bestAtr15 = 0;
  let bestDirection: 1 | -1 = 1;
  for (const symbol of symbols) {
    const quotes = cache[symbol] ?? [];
    if (quotes.length < 4) continue;
    const scan = inspectSymbolImpulse(symbol, quotes);
    if (scan.atr15 > 0 && scan.impulse3 >= scan.atr15 * 1.35 && scan.efficiencyRatio3 >= 0.62 && scan.impulseRatio > bestRatio) {
      bestSymbol = symbol;
      bestRatio = scan.impulseRatio;
      bestAtr15 = scan.atr15;
      bestDirection = scan.direction;
    }
  }
  const card = cards[bestSymbol];
  const decimals = card?.decimals ?? 2;
  const pipSize = Number((10 ** -decimals).toFixed(decimals));
  const atr15 = bestAtr15 > 0 ? bestAtr15 : Math.max(pipSize * 20, quotesAtr15(cache[bestSymbol] ?? []));
  const offset = sanitizeTouchOffset(atr15 * 2.0, pipSize);
  return { symbol: bestSymbol, atr15, direction: bestDirection, offset, decimals, pipSize };
}

export default function ParoliSniperPage(props: Props): ReactElement {
  const { sessionRef, connected, symbols, accounts, accountId, accountKind, balance, currency, onConnect, onAccountChange, onNotice, bindContractListener } = props;

  // All refs declared upfront before any state/useMemo/useCallback to eliminate any Temporal Dead Zone risk.
  const aliveRef = useRef(true);
  const cardsRef = useRef<Record<string, CardState>>({});
  const crossQuoteCacheRef = useRef<Record<string, number[]>>({});
  const digitWindowRef = useRef<Record<string, number[]>>({});
  const enabledRef = useRef<Set<string>>(new Set(HZ_SYMBOLS));
  const jumpRef = useRef(false);
  const symbolsRef = useRef<SymbolInfo[]>(symbols);
  const connectedRef = useRef(connected);
  const accountIdRef = useRef(accountId);
  const selectedTierRef = useRef<Step1Tier>(PAROLI_DEFAULT_TIER);
  const autoVaultRef = useRef(true);
  const parachuteShieldRef = useRef(false);
  const activeTierRef = useRef<Step1Tier>(PAROLI_DEFAULT_TIER);
  const baseRef = useRef(PAROLI_DEFAULT_STAKE);
  const stepsRef = useRef(PAROLI_DEFAULT_STEPS);
  const reinvestRef = useRef(PAROLI_DEFAULT_REINVEST_PCT);
  const thresholdRef = useRef(TIER_DEFAULT_THRESHOLD[PAROLI_DEFAULT_TIER]);
  const thresholdManualRef = useRef(false);
  const directionRef = useRef<ParoliDirection>("both");
  const modeRef = useRef<ProgressionMode>(PAROLI_DEFAULT_MODE);
  const hoppingRef = useRef(true);
  const clusterRef = useRef(PAROLI_DEFAULT_CLUSTER);
  const centerRef = useRef(PAROLI_DEFAULT_CENTER);
  const multipleRef = useRef(TIER_MULTIPLE[PAROLI_DEFAULT_TIER]);
  const slRef = useRef(2.8);
  const tpRef = useRef(2.5);
  const realOkRef = useRef(false);
  const currencyRef = useRef(currency);
  const armedRef = useRef(false);
  const execRef = useRef(false);
  const coolingRef = useRef(false);
  const pnlRef = useRef(0);
  const step1WinsRef = useRef(0);
  const step1MissesRef = useRef(0);
  const peakStepRef = useRef(0);
  const burstRef = useRef<ActiveBurst | null>(null);
  const activeIdsRef = useRef<Set<number>>(new Set<number>());
  const settlementWaitersRef = useRef<Map<number, SettlementWaiter>>(new Map<number, SettlementWaiter>());
  const radarSubsRef = useRef<Map<string, string>>(new Map<string, string>());
  const pendingSubsRef = useRef<Map<string, number>>(new Map<string, number>());
  const seedBuffersRef = useRef<Map<string, SeedBuffer>>(new Map<string, SeedBuffer>());
  const staggerTimersRef = useRef<number[]>([]);
  const subscriptionSeqRef = useRef(0);
  const radarGenerationRef = useRef(0);
  const cooldownTimerRef = useRef<number | undefined>(undefined);
  const scanRef = useRef<() => void>(() => undefined);
  const step2ScanRef = useRef<() => void>(() => undefined);
  const step2TriggerRef = useRef<((trigger: Step2Trigger | null) => void) | null>(null);
  const buyInFlightRef = useRef(false);
  const burstSeqRef = useRef(0);
  const previousAccountRef = useRef(accountId);

  const [enabled, setEnabled] = useState<Set<string>>(() => new Set(HZ_SYMBOLS));
  const [jumpEnabled, setJumpEnabled] = useState(false);
  const [cards, setCards] = useState<Record<string, CardState>>({});
  const [burst, setBurst] = useState<ActiveBurst | null>(null);
  const [armed, setArmed] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [cooling, setCooling] = useState(false);
  const [phase, setPhase] = useState("Connect to Deriv to open the radar pool.");
  const [step1Tier, setStep1Tier] = useState<Step1Tier>(PAROLI_DEFAULT_TIER);
  const [autoVaultShift, setAutoVaultShift] = useState(true);
  const [parachuteShield, setParachuteShield] = useState(false);
  const [baseStake, setBaseStake] = useState(PAROLI_DEFAULT_STAKE);
  const [threshold, setThreshold] = useState(TIER_DEFAULT_THRESHOLD[PAROLI_DEFAULT_TIER]);
  const [isThresholdManual, setIsThresholdManual] = useState(false);
  const [steps, setSteps] = useState(PAROLI_DEFAULT_STEPS);
  const [reinvestPct, setReinvestPct] = useState(PAROLI_DEFAULT_REINVEST_PCT);
  const [direction, setDirection] = useState<ParoliDirection>("both");
  const [progressionMode, setProgressionMode] = useState<ProgressionMode>(PAROLI_DEFAULT_MODE);
  const [radarHopping, setRadarHopping] = useState(true);
  const [clusterThreshold, setClusterThreshold] = useState(PAROLI_DEFAULT_CLUSTER);
  const [centerThreshold, setCenterThreshold] = useState(PAROLI_DEFAULT_CENTER);
  const [pnl, setPnl] = useState(0);
  const [bursts, setBursts] = useState<BurstRow[]>([]);
  const [step1Wins, setStep1Wins] = useState(0);
  const [step1Misses, setStep1Misses] = useState(0);
  const [peakStep, setPeakStep] = useState(0);
  const [stopLoss, setStopLoss] = useState(2.8);
  const [takeProfit, setTakeProfit] = useState(2.5);
  const [isSlManual, setIsSlManual] = useState(false);
  const [isTpManual, setIsTpManual] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [advisor, setAdvisor] = useState<SessionAdvisorState | null>(null);
  const [confirmIntent, setConfirmIntent] = useState<ConfirmIntent | null>(null);
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [realOk, setRealOk] = useState(false);

  const vaultResolution = useMemo(
    () => resolveActiveTier(step1Tier, autoVaultShift && progressionMode === "adaptive_regime", pnl, baseStake),
    [autoVaultShift, baseStake, pnl, progressionMode, step1Tier],
  );
  const activeTier = vaultResolution.tier;

  const liveRegimeRoute = useMemo(() => {
    const feedMap: Record<string, FeedMeta> = {};
    for (const symbol of HZ_SYMBOLS) {
      const card = cards[symbol];
      if (!card) continue;
      feedMap[symbol] = {
        decimals: card.decimals,
        centerDrought: card.centerDrought,
        ready: Boolean(card.ready && card.streaming && enabled.has(symbol)),
      };
    }
    return evaluateMomentumRegime(HZ_SYMBOLS, feedMap, crossQuoteCacheRef.current, HZ_SYMBOLS[0]);
  }, [cards, enabled]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      if (cooldownTimerRef.current !== undefined) window.clearTimeout(cooldownTimerRef.current);
      for (const timer of staggerTimersRef.current) window.clearTimeout(timer);
      staggerTimersRef.current = [];
      if (step2TriggerRef.current) {
        step2TriggerRef.current(null);
        step2TriggerRef.current = null;
      }
      for (const waiter of settlementWaitersRef.current.values()) window.clearTimeout(waiter.timer);
      settlementWaitersRef.current.clear();
      seedBuffersRef.current.clear();
      const session = sessionRef.current;
      if (session && burstRef.current) {
        for (const leg of burstRef.current.legs) if (leg.watchId) void session.forget(leg.watchId);
      }
    };
  }, [sessionRef]);

  useEffect(() => {
    connectedRef.current = connected;
    accountIdRef.current = accountId;
    symbolsRef.current = symbols;
    enabledRef.current = enabled;
    jumpRef.current = jumpEnabled;
    selectedTierRef.current = step1Tier;
    autoVaultRef.current = autoVaultShift;
    parachuteShieldRef.current = parachuteShield;
    activeTierRef.current = activeTier;
    baseRef.current = baseStake;
    stepsRef.current = steps;
    reinvestRef.current = reinvestPct;
    thresholdRef.current = threshold;
    thresholdManualRef.current = isThresholdManual;
    directionRef.current = direction;
    modeRef.current = progressionMode;
    hoppingRef.current = radarHopping;
    clusterRef.current = clusterThreshold;
    centerRef.current = centerThreshold;
    slRef.current = stopLoss;
    tpRef.current = takeProfit;
    realOkRef.current = realOk;
    currencyRef.current = currency;
  }, [
    accountId,
    activeTier,
    autoVaultShift,
    baseStake,
    centerThreshold,
    clusterThreshold,
    connected,
    currency,
    direction,
    enabled,
    isThresholdManual,
    jumpEnabled,
    parachuteShield,
    progressionMode,
    radarHopping,
    realOk,
    reinvestPct,
    step1Tier,
    steps,
    stopLoss,
    symbols,
    takeProfit,
    threshold,
  ]);

  useEffect(() => {
    if (isThresholdManual) return;
    const calibrated = TIER_DEFAULT_THRESHOLD[activeTier];
    if (threshold !== calibrated) {
      thresholdRef.current = calibrated;
      setThreshold(calibrated);
    }
  }, [activeTier, isThresholdManual, threshold]);

  const fallbackMultiple = TIER_MULTIPLE[activeTier];
  const multiple = preview?.multiple ?? fallbackMultiple;
  useEffect(() => {
    multipleRef.current = multiple;
  }, [multiple]);

  const maxStepsForMode = useMemo(() => modeSteps(progressionMode, steps), [progressionMode, steps]);
  const effectiveBaseStake = useMemo(
    () => clampStakeForTier(baseStake, activeTier, maxStepsForMode),
    [activeTier, baseStake, maxStepsForMode],
  );

  const plan = useMemo(
    () =>
      buildModePlan(
        progressionMode,
        effectiveBaseStake,
        steps,
        reinvestPct,
        direction === "under" ? "under" : "over",
        activeTier,
        liveRegimeRoute.regime,
        parachuteShield,
      ),
    [activeTier, direction, effectiveBaseStake, liveRegimeRoute.regime, parachuteShield, progressionMode, reinvestPct, steps],
  );

  const commitCards = useCallback((next: Record<string, CardState>) => {
    cardsRef.current = next;
    setCards(next);
  }, []);

  const updateCard = useCallback(
    (symbol: string, patch: Partial<CardState>) => {
      const current = cardsRef.current[symbol];
      if (!current) return;
      commitCards({ ...cardsRef.current, [symbol]: { ...current, ...patch } });
    },
    [commitCards],
  );

  const clearCooldown = useCallback(() => {
    coolingRef.current = false;
    setCooling(false);
    if (cooldownTimerRef.current !== undefined) {
      window.clearTimeout(cooldownTimerRef.current);
      cooldownTimerRef.current = undefined;
    }
  }, []);

  const showAdvisor = useCallback(
    (mode: SessionAdvisorMode, guardCost?: number) => {
      armedRef.current = false;
      setArmed(false);
      clearCooldown();
      const cap = modeSteps(modeRef.current, stepsRef.current);
      setAdvisor({
        mode,
        pnl: round2(pnlRef.current),
        wins: step1WinsRef.current,
        losses: step1MissesRef.current,
        peakLevel: Math.min(cap, peakStepRef.current),
        stopLoss: Math.abs(slRef.current),
        takeProfit: tpRef.current,
        nextBundleCost: guardCost,
      });
      setPhase(
        mode === "TP_HIT"
          ? "Take profit hit - sniper stopped"
          : mode === "SL_PARTIAL_WINS"
            ? "Stop loss hit after earlier wins - sniper stopped"
            : "Zero-win stop loss - sniper stopped",
      );
    },
    [clearCooldown],
  );

  const beginCooldown = useCallback((label: string) => {
    coolingRef.current = true;
    setCooling(true);
    setPhase(label + " - 1.5s cooldown");
    if (cooldownTimerRef.current !== undefined) window.clearTimeout(cooldownTimerRef.current);
    cooldownTimerRef.current = window.setTimeout(() => {
      cooldownTimerRef.current = undefined;
      coolingRef.current = false;
      setCooling(false);
      if (armedRef.current) {
        setPhase(
          "Scanning " +
            enabledRef.current.size +
            " enabled feeds (" +
            activeTierRef.current +
            "% Step-1 · " +
            thresholdRef.current +
            "t drought)...",
        );
        scanRef.current();
      } else {
        setPhase("Burst complete - start the sniper when ready");
      }
    }, PAROLI_COOLDOWN_MS);
  }, []);

  const stopEngine = useCallback(
    (label: string) => {
      armedRef.current = false;
      setArmed(false);
      if (!execRef.current) clearCooldown();
      setPhase(label);
    },
    [clearCooldown],
  );

  const finalizeBurst = useCallback(
    (current: ActiveBurst, outcome: ParoliOutcome) => {
      if (current.legs.some((leg) => leg.status === "open") || activeIdsRef.current.size > 0) return;

      const net = computeSettledBurstPnl(current.legs, current.baseStake);
      const stepResults: StepResult[] = ["-", "-", "-"];
      for (let step = 1; step <= 3; step += 1) {
        const stepLegs = current.legs.filter((leg) => leg.step === step);
        if (stepLegs.length === 0) continue;
        const wins = stepLegs.filter((leg) => leg.status === "won").length;
        stepResults[step - 1] = wins === stepLegs.length ? "WIN" : wins === 0 ? "LOSS" : "PARTIAL";
      }
      if (outcome === "ROLL_ABORTED" && stepResults[current.step - 1] === "-") {
        stepResults[current.step - 1] = "ABORT";
      }

      const first = current.legs.find((leg) => leg.step === 1);
      if (first?.status === "won") {
        step1WinsRef.current += 1;
        setStep1Wins(step1WinsRef.current);
      } else if (first?.status === "lost") {
        step1MissesRef.current += 1;
        setStep1Misses(step1MissesRef.current);
      }

      const highestExecutedStep = current.legs.reduce((max, leg) => Math.max(max, leg.step), 0);
      peakStepRef.current = Math.min(current.totalSteps, Math.max(peakStepRef.current, highestExecutedStep));
      setPeakStep(peakStepRef.current);

      pnlRef.current = round2(pnlRef.current + net);
      setPnl(pnlRef.current);

      const resolvedAfter = resolveActiveTier(
        selectedTierRef.current,
        autoVaultRef.current && modeRef.current === "adaptive_regime",
        pnlRef.current,
        baseRef.current,
      );
      activeTierRef.current = resolvedAfter.tier;
      if (!thresholdManualRef.current) {
        thresholdRef.current = TIER_DEFAULT_THRESHOLD[resolvedAfter.tier];
      }

      const step2Legs = current.legs.filter((leg) => leg.step === 2);
      const step3Legs = current.legs.filter((leg) => leg.step === 3);
      const summaryLegs = step3Legs.length > 0 ? [...step2Legs, ...step3Legs] : step2Legs;
      const initialStep1Stake = first ? first.stake : current.baseStake;
      const row: BurstRow = {
        id: current.id,
        time: Date.now(),
        mode: current.mode,
        tier: current.tier,
        step2Regime: current.step2Regime,
        symbol: current.symbol,
        tail: current.tail,
        triggerDrought: current.triggerDrought,
        step2Symbol: current.step2Symbol ?? step2Legs[0]?.symbol ?? null,
        step2Contract:
          summaryLegs.length > 0 ? summaryLegs.map((leg) => contractLabel(leg.contract, leg.barrier)).join(" + ") : null,
        stepResults,
        outcome,
        maxRisk: initialStep1Stake,
        profit: net,
      };
      setBursts((previous) => [row, ...previous].slice(0, 300));
      burstRef.current = null;
      setBurst(null);
      execRef.current = false;
      setExecuting(false);

      if (pnlRef.current >= tpRef.current) {
        showAdvisor("TP_HIT");
        return;
      }
      if (pnlRef.current <= -Math.abs(slRef.current)) {
        showAdvisor(step1WinsRef.current > 0 ? "SL_PARTIAL_WINS" : "SL_ZERO_WINS");
        return;
      }
      beginCooldown(OUTCOME_LABEL[outcome]);
    },
    [beginCooldown, showAdvisor],
  );

  const cancelWait = useCallback((contractId: number) => {
    const waiter = settlementWaitersRef.current.get(contractId);
    if (!waiter) return;
    window.clearTimeout(waiter.timer);
    settlementWaitersRef.current.delete(contractId);
  }, []);

  const waitForSettlement = useCallback((contractId: number): Promise<unknown> => {
    return new Promise<unknown>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        settlementWaitersRef.current.delete(contractId);
        reject(new Error("SettlementTimeout"));
      }, SETTLEMENT_TIMEOUT_MS);
      settlementWaitersRef.current.set(contractId, {
        timer,
        resolve: (payload: unknown) => {
          window.clearTimeout(timer);
          settlementWaitersRef.current.delete(contractId);
          resolve(payload);
        },
      });
    });
  }, []);

  const handleContract = useCallback((raw: unknown) => {
    const data = asContract(raw);
    const id = Number(data.contract_id ?? 0);
    if (!Number.isFinite(id) || id <= 0 || !activeIdsRef.current.has(id)) return;
    const current = burstRef.current;
    if (!current) return;
    const index = current.legs.findIndex((leg) => leg.contractId === id);
    if (index < 0) return;
    if (isSold(data)) {
      const waiter = settlementWaitersRef.current.get(id);
      if (waiter) waiter.resolve(data);
      return;
    }
    const rawProfit = Number(data.profit);
    if (Number.isFinite(rawProfit)) {
      const legs = current.legs.map((leg) => (leg.contractId === id ? { ...leg, profit: round2(rawProfit) } : leg));
      const next = { ...current, legs };
      burstRef.current = next;
      setBurst(next);
    }
    setPhase("BURST LOCKED ON " + current.symbol + " · STEP " + current.step + " OF " + current.totalSteps + " - live");
  }, []);

  const releaseAborted = useCallback(
    (message: string) => {
      burstRef.current = null;
      setBurst(null);
      execRef.current = false;
      setExecuting(false);
      onNotice(message, "bad");
      beginCooldown("Burst aborted");
    },
    [beginCooldown, onNotice],
  );

  const waitForStep2Trigger = useCallback((): Promise<Step2Trigger | null> => {
    return new Promise<Step2Trigger | null>((resolve) => {
      step2TriggerRef.current = resolve;
    });
  }, []);

  const quoteOneTouchWithHygiene = useCallback(
    async (
      symbol: string,
      stake: number,
      rawOffset: unknown,
      direction: 1 | -1,
    ): Promise<{ quote: Quote; barrier: string; multiple: number }> => {
      const session = sessionRef.current;
      if (!session) throw new Error("NoSession");
      const decimals = cardsRef.current[symbol]?.decimals ?? 2;
      const pipSize = Number((10 ** -decimals).toFixed(decimals));
      let offset = sanitizeTouchOffset(rawOffset, pipSize);
      let barrier = formatTouchBarrier(offset, pipSize, decimals, direction);
      const acctCurrency = currencyRef.current || "USD";

      const sendTouchQuote = async (candidateBarrier: string): Promise<Quote> => {
        const params: Record<string, unknown> = {
          symbol,
          contract: "ONETOUCH",
          barrier: candidateBarrier,
          duration: 5,
          durationUnit: "t",
          stake,
          currency: acctCurrency,
        };
        delete params.barrier2;
        return session.quote(params as never);
      };

      let quote: Quote;
      try {
        quote = await sendTouchQuote(barrier);
      } catch (error) {
        if (/away from the spot/i.test(errorText(error))) {
          offset = sanitizeTouchOffset(offset * 2.2, pipSize);
          barrier = formatTouchBarrier(offset, pipSize, decimals, direction);
          quote = await sendTouchQuote(barrier);
        } else {
          throw error;
        }
      }

      if (Number(quote.payout) < stake * PAROLI_TOUCH_MIN_MULTIPLE) {
        offset = sanitizeTouchOffset(offset * 1.45, pipSize);
        barrier = formatTouchBarrier(offset, pipSize, decimals, direction);
        try {
          quote = await sendTouchQuote(barrier);
        } catch (error) {
          if (/away from the spot/i.test(errorText(error))) {
            offset = sanitizeTouchOffset(offset * 2.2, pipSize);
            barrier = formatTouchBarrier(offset, pipSize, decimals, direction);
            quote = await sendTouchQuote(barrier);
          } else {
            throw error;
          }
        }
      }

      const multipleValue = stake > 0 ? round2(Number(quote.payout) / stake) : 0;
      return { quote, barrier, multiple: multipleValue };
    },
    [sessionRef],
  );

  const placeStep = useCallback(
    async (
      base: ActiveBurst,
      step: number,
      symbol: string,
      requests: LegRequest[],
      preQuotedTouch?: { quote: Quote; barrier: string },
    ): Promise<{ current: ActiveBurst; won: boolean; settledPayout: number; legStatuses: boolean[] }> => {
      const session = sessionRef.current;
      if (!session) throw new Error("NoSession");
      let current = base;
      const outlay = round2(requests.reduce((sum, request) => sum + request.stake, 0));
      current = { ...current, step, stepStake: outlay, stepPayout: 0 };
      burstRef.current = current;
      setBurst(current);
      peakStepRef.current = Math.min(base.totalSteps, Math.max(peakStepRef.current, step));
      setPeakStep(peakStepRef.current);
      setPhase("BURST LOCKED ON " + symbol + " · STEP " + step + " OF " + current.totalSteps + " - requesting quote");

      const acctCurrency = currencyRef.current || "USD";
      const quotes: Array<{ request: LegRequest; id: string; ask: number; payout: number }> = [];
      for (const request of requests) {
        if (request.contract === "ONETOUCH") {
          if (preQuotedTouch) {
            const cleanReq: LegRequest = { ...request, barrier: preQuotedTouch.barrier };
            quotes.push({
              request: cleanReq,
              id: preQuotedTouch.quote.id,
              ask: preQuotedTouch.quote.ask,
              payout: round2(preQuotedTouch.quote.payout),
            });
            continue;
          }
          const dir: 1 | -1 = String(request.barrier).trim().startsWith("-") ? -1 : 1;
          const touchResult = await quoteOneTouchWithHygiene(symbol, request.stake, request.barrier, dir);
          if (!aliveRef.current) throw new Error("Unmounted");
          const cleanReq: LegRequest = { ...request, barrier: touchResult.barrier };
          quotes.push({
            request: cleanReq,
            id: touchResult.quote.id,
            ask: touchResult.quote.ask,
            payout: round2(touchResult.quote.payout),
          });
          continue;
        }

        const cleanBarrier = sanitizeDigitBarrier(request.barrier);
        const params: Record<string, unknown> = {
          symbol,
          contract: request.contract,
          barrier: cleanBarrier,
          duration: 1,
          durationUnit: "t",
          stake: request.stake,
          currency: acctCurrency,
        };
        delete params.barrier2;
        const quote = await session.quote(params as never);
        if (!aliveRef.current) throw new Error("Unmounted");
        quotes.push({
          request: { ...request, barrier: cleanBarrier },
          id: quote.id,
          ask: quote.ask,
          payout: round2(quote.payout),
        });
      }

      const quotedPayout = round2(quotes.reduce((sum, item) => sum + item.payout, 0));
      current = { ...current, stepPayout: quotedPayout };
      burstRef.current = current;
      setBurst(current);
      setPhase("BURST LOCKED ON " + symbol + " · STEP " + step + " OF " + current.totalSteps + " - buying");

      buyInFlightRef.current = true;
      const contractIds = await Promise.all(quotes.map((item) => session.buy(item.id, item.ask)));
      buyInFlightRef.current = false;
      if (!aliveRef.current) throw new Error("Unmounted");

      const pending = quotes.map((item, index) => {
        const contractId = contractIds[index];
        activeIdsRef.current.add(contractId);
        const leg: BurstLeg = {
          step,
          stake: round2(item.ask > 0 ? item.ask : item.request.stake),
          payout: item.payout,
          contractId,
          watchId: "",
          profit: 0,
          status: "open",
          contract: item.request.contract,
          barrier: item.request.barrier,
          symbol,
          collected: 0,
        };
        current = { ...current, legs: [...current.legs, leg] };
        return { contractId, item, settlement: waitForSettlement(contractId) };
      });
      burstRef.current = current;
      setBurst(current);

      for (const entry of pending) {
        let watchId = "";
        try {
          watchId = await session.watch(entry.contractId);
        } catch (error) {
          cancelWait(entry.contractId);
          throw error;
        }
        if (watchId) {
          current = {
            ...current,
            legs: current.legs.map((leg) => (leg.contractId === entry.contractId ? { ...leg, watchId } : leg)),
          };
          burstRef.current = current;
          setBurst(current);
        }
      }

      if (!aliveRef.current) {
        for (const entry of pending) {
          const leg = current.legs.find((item) => item.contractId === entry.contractId);
          if (leg?.watchId) void session.forget(leg.watchId);
        }
        throw new Error("Unmounted");
      }

      const payloads = await Promise.all(pending.map((entry) => entry.settlement));
      if (!aliveRef.current) throw new Error("Unmounted");

      const legStatuses: boolean[] = [];
      let settledPayout = 0;
      for (let index = 0; index < pending.length; index += 1) {
        const entry = pending[index];
        const data = asContract(payloads[index]);
        const rawProfit = Number(data.profit);
        const statusText = String(data.status ?? "").toLowerCase();
        const won = (Number.isFinite(rawProfit) && rawProfit > 0) || statusText === "won";
        const buyPrice = Number(data.buy_price);
        const actualStake = round2(
          Number.isFinite(buyPrice) && buyPrice > 0
            ? buyPrice
            : entry.item.ask > 0
              ? entry.item.ask
              : entry.item.request.stake,
        );
        const sellPrice = Number(data.sell_price);
        const contractPayout = Number(data.payout);
        const collected = won
          ? round2(
              Number.isFinite(sellPrice) && sellPrice > 0
                ? sellPrice
                : Number.isFinite(contractPayout) && contractPayout > 0
                  ? contractPayout
                  : Number.isFinite(rawProfit) && rawProfit > 0
                    ? actualStake + rawProfit
                    : entry.item.payout,
            )
          : 0;
        const profit = won ? round2(collected - actualStake) : round2(-actualStake);
        settledPayout = round2(settledPayout + collected);
        activeIdsRef.current.delete(entry.contractId);
        const leg = current.legs.find((item) => item.contractId === entry.contractId);
        if (leg?.watchId) void session.forget(leg.watchId);
        current = {
          ...current,
          legs: current.legs.map((item) =>
            item.contractId === entry.contractId
              ? {
                  ...item,
                  stake: actualStake,
                  profit,
                  status: won ? "won" : "lost",
                  collected,
                  settledPayload: data,
                }
              : item,
          ),
        };
        legStatuses.push(won);
      }
      current = { ...current, stepPayout: settledPayout };
      burstRef.current = current;
      setBurst(current);
      return { current, won: legStatuses.every(Boolean), settledPayout, legStatuses };
    },
    [cancelWait, quoteOneTouchWithHygiene, sessionRef, waitForSettlement],
  );

  const pickBestCenterFeed = useCallback((fallbackSymbol: string): string => {
    if (!hoppingRef.current) return fallbackSymbol;
    let bestSym = fallbackSymbol;
    let bestCenter = cardsRef.current[fallbackSymbol]?.centerDrought ?? -1;
    for (const sym of enabledRef.current) {
      const c = cardsRef.current[sym];
      if (c?.ready && c.streaming && c.overAvailable && c.underAvailable && c.centerDrought > bestCenter) {
        bestCenter = c.centerDrought;
        bestSym = sym;
      }
    }
    return bestSym;
  }, []);

  const pickBestClusterFeed = useCallback(
    (fallbackSymbol: string, fallbackTail: ParoliTail): { symbol: string; tail: ParoliTail; streak: number } => {
      if (!hoppingRef.current) return { symbol: fallbackSymbol, tail: fallbackTail, streak: 0 };
      let bestSym = fallbackSymbol;
      let bestTail: ParoliTail = fallbackTail;
      let bestStreak = -1;
      for (const sym of enabledRef.current) {
        const c = cardsRef.current[sym];
        if (!c || !c.ready || !c.streaming) continue;
        if (directionRef.current !== "under" && c.overAvailable && c.lowStreak > bestStreak) {
          bestStreak = c.lowStreak;
          bestSym = sym;
          bestTail = "over";
        }
        if (directionRef.current !== "over" && c.underAvailable && c.highStreak > bestStreak) {
          bestStreak = c.highStreak;
          bestSym = sym;
          bestTail = "under";
        }
      }
      return { symbol: bestSym, tail: bestTail, streak: Math.max(0, bestStreak) };
    },
    [],
  );

  const executeBurst = useCallback(
    async (initial: ActiveBurst): Promise<void> => {
      const session = sessionRef.current;
      if (!session) return;
      let current = initial;
      try {
        const step1 = await placeStep(current, 1, current.symbol, [
          step1LegRequest(current.tier, current.tail, current.baseStake),
        ]);
        current = step1.current;
        if (!aliveRef.current) return;
        if (!step1.won) {
          finalizeBurst(current, "STEP_1_MISS");
          return;
        }

        const settledStep1Payout = step1.settledPayout;

        if (current.mode === "adaptive_regime") {
          const feedMap: Record<string, FeedMeta> = {};
          for (const sym of HZ_SYMBOLS) {
            const card = cardsRef.current[sym];
            if (!card) continue;
            feedMap[sym] = {
              decimals: card.decimals,
              centerDrought: card.centerDrought,
              ready: Boolean(card.ready && card.streaming && enabledRef.current.has(sym)),
            };
          }
          const route = evaluateMomentumRegime(HZ_SYMBOLS, feedMap, crossQuoteCacheRef.current, current.symbol);
          const { deployable, lockedPrincipal } = parachuteRollBudget(
            settledStep1Payout,
            current.baseStake,
            current.parachuteShield,
          );
          const crossSplit = crossPhysicsStakeSplit(deployable, current.reinvestPct);

          let preQuotedTouch: { quote: Quote; barrier: string } | undefined;
          let resolvedRegime: Step2Regime = "chop";
          let step2Symbol = route.symbol;
          let step2Tail: ParoliTail = current.tail;

          if (route.regime === "momentum" && crossSplit.dualLeg) {
            try {
              const touchCandidate = await quoteOneTouchWithHygiene(
                route.symbol,
                crossSplit.touchStake,
                route.offset,
                route.direction,
              );
              if (touchCandidate.multiple >= PAROLI_TOUCH_MIN_MULTIPLE) {
                resolvedRegime = "momentum";
                preQuotedTouch = { quote: touchCandidate.quote, barrier: touchCandidate.barrier };
                step2Symbol = route.symbol;
                step2Tail = route.direction > 0 ? "over" : "under";
              }
            } catch {
              resolvedRegime = "chop";
            }
          }

          if (resolvedRegime === "chop") {
            if (current.totalSteps >= 3) {
              const clusterTarget = pickBestClusterFeed(current.symbol, current.tail);
              step2Symbol = clusterTarget.symbol;
              step2Tail = clusterTarget.tail;
            } else {
              step2Symbol = pickBestCenterFeed(current.symbol);
            }
          }

          current = {
            ...current,
            step: 2,
            step2Regime: resolvedRegime,
            armedStep2: false,
            step2Symbol,
            step2Kind: resolvedRegime === "momentum" ? step2Tail : current.totalSteps >= 3 ? step2Tail : "cushion",
            step2Metric: resolvedRegime === "momentum" ? route.impulseRatio : (cardsRef.current[step2Symbol]?.centerDrought ?? 0),
          };
          burstRef.current = current;
          setBurst(current);

          let adaptiveStep2Reqs = step2Requests(
            "adaptive_regime",
            step2Tail,
            settledStep1Payout,
            current.baseStake,
            current.reinvestPct,
            resolvedRegime,
            current.totalSteps,
            current.parachuteShield,
          );
          if (resolvedRegime === "momentum" && preQuotedTouch) {
            adaptiveStep2Reqs = adaptiveStep2Reqs.map((req) =>
              req.contract === "ONETOUCH" ? { ...req, barrier: preQuotedTouch.barrier } : req,
            );
          }

          const step2 = await placeStep(current, 2, step2Symbol, adaptiveStep2Reqs, preQuotedTouch);
          current = step2.current;
          if (!aliveRef.current) return;

          // If Step 2 was Momentum Cross-Physics Smash (2-leg):
          if (resolvedRegime === "momentum" && adaptiveStep2Reqs.length === 2) {
            const step2Legs = current.legs.filter((leg) => leg.step === 2);
            const digitWon = step2Legs[0]?.status === "won";
            const touchWon = step2Legs[1]?.status === "won";
            if (!digitWon && !touchWon) {
              finalizeBurst(current, lockedPrincipal > 0 ? "PARACHUTE_BREAK_EVEN" : "STEP_2_CROSS_MISS");
              return;
            }
            if (current.totalSteps < 3 || step2.settledPayout < PAROLI_MIN_STAKE * 2) {
              if (digitWon && touchWon) finalizeBurst(current, "CROSS_PHYSICS_DOUBLE_SMASH");
              else if (!digitWon && touchWon) finalizeBurst(current, "BARRIER_RESCUE_WIN");
              else finalizeBurst(current, "DIGIT_CUSHION_WIN");
              return;
            }
            // In 3-step mode, lock the Step-2 smash winnings across the 10-Digit Cushion on Step 3!
            const step3Sym = pickBestCenterFeed(step2Symbol);
            const step3Reqs = step3Requests("adaptive_regime", step2Tail, step2.settledPayout, current.reinvestPct, current.tier);
            const step3 = await placeStep(current, 3, step3Sym, step3Reqs);
            current = step3.current;
            if (!aliveRef.current) return;
            if (step3.legStatuses.every(Boolean) && step3Reqs.length === 2) {
              finalizeBurst(current, "STEP3_MEGA_JACKPOT");
            } else if (step3.legStatuses.some(Boolean)) {
              finalizeBurst(current, digitWon && touchWon ? "CROSS_PHYSICS_DOUBLE_SMASH" : "CUSHION_LOCK_WIN");
            } else {
              finalizeBurst(current, lockedPrincipal > 0 ? "PARACHUTE_BREAK_EVEN" : "STEP_3_BREAK");
            }
            return;
          }

          // Chop 2-Step Cushion:
          if (current.totalSteps < 3) {
            if (step2.legStatuses.every(Boolean) && adaptiveStep2Reqs.length === 2) {
              finalizeBurst(current, "CUSHION_DOUBLE_JACKPOT");
            } else if (step2.legStatuses.some(Boolean)) {
              finalizeBurst(current, "CUSHION_LOCK_WIN");
            } else {
              finalizeBurst(current, lockedPrincipal > 0 ? "PARACHUTE_BREAK_EVEN" : "STEP_2_BREAK");
            }
            return;
          }

          // Chop 3-Step Asymmetric Funnel: Step 2 (50% / 40% accelerator) -> Step 3 (100% 10-Digit Cushion Lock)
          if (!step2.won) {
            finalizeBurst(current, lockedPrincipal > 0 ? "PARACHUTE_BREAK_EVEN" : "STEP_2_BREAK");
            return;
          }
          const step3Symbol = pickBestCenterFeed(step2Symbol);
          const step3Reqs = step3Requests("adaptive_regime", step2Tail, step2.settledPayout, current.reinvestPct, current.tier);
          const step3 = await placeStep(current, 3, step3Symbol, step3Reqs);
          current = step3.current;
          if (!aliveRef.current) return;
          if (step3.legStatuses.every(Boolean) && step3Reqs.length === 2) {
            finalizeBurst(current, "STEP3_MEGA_JACKPOT");
          } else if (step3.legStatuses.some(Boolean)) {
            finalizeBurst(current, "CUSHION_LOCK_WIN");
          } else {
            finalizeBurst(current, lockedPrincipal > 0 ? "PARACHUTE_BREAK_EVEN" : "STEP_3_BREAK");
          }
          return;
        }

        let target: Step2Trigger;
        if (current.mode === "cross_physics_smash") {
          const momentum = crossMomentumTarget(HZ_SYMBOLS, cardsRef.current, crossQuoteCacheRef.current, current.symbol);
          target = { symbol: momentum.symbol, kind: momentum.direction > 0 ? "over" : "under", metric: momentum.atr15 };
          current = {
            ...current,
            step: 2,
            step2Regime: "momentum",
            armedStep2: false,
            step2Symbol: target.symbol,
            step2Kind: target.kind,
            step2Metric: target.metric,
          };
        } else if (current.mode === "tri_cushion") {
          const momentum = crossMomentumTarget(HZ_SYMBOLS, cardsRef.current, crossQuoteCacheRef.current, current.symbol);
          target = { symbol: momentum.symbol, kind: momentum.direction > 0 ? "over" : "under", metric: momentum.atr15 };
          current = {
            ...current,
            step: 2,
            armedStep2: false,
            step2Symbol: target.symbol,
            step2Kind: target.kind,
            step2Metric: target.metric,
          };
        } else if (current.radarHopping) {
          current = { ...current, step: 2, armedStep2: true };
          burstRef.current = current;
          setBurst(current);
          peakStepRef.current = Math.min(current.totalSteps, Math.max(peakStepRef.current, 2));
          setPeakStep(peakStepRef.current);
          setPhase("HOUSE MONEY ARMED: $" + settledStep1Payout.toFixed(2) + " READY FOR STEP 2 · SCANNING ACTIVE FEEDS...");
          const triggered = await waitForStep2Trigger();
          if (!aliveRef.current) return;
          if (!triggered) {
            finalizeBurst(current, "ROLL_ABORTED");
            return;
          }
          target = triggered;
          current = {
            ...current,
            armedStep2: false,
            step2Symbol: target.symbol,
            step2Kind: target.kind,
            step2Metric: target.metric,
          };
        } else {
          const kind: Step2Trigger["kind"] = current.mode === "paroli_cushion" ? "cushion" : current.tail;
          target = { symbol: current.symbol, kind, metric: 0 };
          current = { ...current, step: 2, step2Symbol: current.symbol, step2Kind: kind };
        }
        burstRef.current = current;
        setBurst(current);

        const step2Tail: ParoliTail = target.kind === "under" ? "under" : "over";
        let step2RequestsForMode = step2Requests(
          current.mode,
          step2Tail,
          settledStep1Payout,
          current.baseStake,
          current.reinvestPct,
        );
        if (current.mode === "cross_physics_smash") {
          const card = cardsRef.current[target.symbol];
          const decimals = card?.decimals ?? 2;
          const pipSize = Number((10 ** -decimals).toFixed(decimals));
          const cache = crossQuoteCacheRef.current[target.symbol] ?? [];
          const atr15 = quotesAtr15(cache);
          const baseTouch = sanitizeTouchOffset(atr15 * 2.0, pipSize);
          const direction = target.kind === "over" ? 1 : -1;
          step2RequestsForMode = step2RequestsForMode.map((request) =>
            request.contract === "ONETOUCH"
              ? { ...request, barrier: formatTouchBarrier(baseTouch, pipSize, decimals, direction) }
              : request,
          );
        }

        const step2 = await placeStep(current, 2, target.symbol, step2RequestsForMode);
        current = step2.current;
        if (!aliveRef.current) return;

        if (current.mode === "cross_physics_smash") {
          const step2Legs = current.legs.filter((leg) => leg.step === 2);
          const digitWon = step2Legs[0]?.status === "won";
          const touchWon = step2Legs[1]?.status === "won";
          if (digitWon && touchWon) finalizeBurst(current, "CROSS_PHYSICS_DOUBLE_SMASH");
          else if (!digitWon && touchWon) finalizeBurst(current, "BARRIER_RESCUE_WIN");
          else if (digitWon && !touchWon) finalizeBurst(current, "DIGIT_CUSHION_WIN");
          else finalizeBurst(current, "STEP_2_CROSS_MISS");
          return;
        }
        if (current.mode === "tri_cushion") {
          const wins = step2.legStatuses.filter(Boolean).length;
          if (wins === 3) finalizeBurst(current, "TRI_CUSHION_TRIPLE_CROWN");
          else if (wins === 2) finalizeBurst(current, "TRI_CUSHION_DOUBLE_LOCK");
          else if (wins === 1) finalizeBurst(current, "TRI_CUSHION_FLOOR_WIN");
          else finalizeBurst(current, "STEP_2_BREAK");
          return;
        }
        if (current.mode === "paroli_cushion") {
          if (step2.legStatuses.every(Boolean) && step2RequestsForMode.length === 2) {
            finalizeBurst(current, "CUSHION_DOUBLE_JACKPOT");
          } else if (step2.legStatuses.some(Boolean)) {
            finalizeBurst(current, "CUSHION_LOCK_WIN");
          } else {
            finalizeBurst(current, "STEP_2_BREAK");
          }
          return;
        }
        if (!step2.won) {
          finalizeBurst(current, current.mode === "parachute_skim" ? "PARACHUTE_BREAK_EVEN" : "STEP_2_BREAK");
          return;
        }
        if (current.totalSteps >= 3) {
          const step3 = await placeStep(
            current,
            3,
            target.symbol,
            step3Requests(current.mode, step2Tail, step2.settledPayout, current.reinvestPct, current.tier),
          );
          current = step3.current;
          if (!aliveRef.current) return;
          finalizeBurst(current, step3.won ? "STEP3_MEGA_JACKPOT" : "STEP_3_BREAK");
          return;
        }
        finalizeBurst(current, "PAROLI_JACKPOT");
      } catch (error) {
        if (!aliveRef.current) return;
        const latest = burstRef.current ?? current;
        const errorCode = error instanceof DerivError ? error.code : "";
        if (buyInFlightRef.current && (!(error instanceof DerivError) || errorCode === "Timeout" || errorCode === "Socket")) {
          buyInFlightRef.current = false;
          armedRef.current = false;
          setArmed(false);
          setPhase("Buy acknowledgement missing - radar locked; verify the contract in Deriv before reloading");
          onNotice(
            "The buy request did not return a contract id (" +
              errorText(error) +
              "). The radar lock is held; verify the contract in Deriv and reload after it settles.",
            "bad",
          );
          return;
        }
        buyInFlightRef.current = false;
        if (activeIdsRef.current.size > 0) {
          armedRef.current = false;
          setArmed(false);
          setPhase("Settlement lock held - verify the open contract in Deriv");
          onNotice(
            "A contract was bought but did not settle cleanly (" +
              errorText(error) +
              "). The radar lock is held; verify the open contract in Deriv and reload the page after it settles.",
            "bad",
          );
          return;
        }
        if (latest.legs.some((leg) => leg.status === "won")) {
          onNotice("The next roll could not be placed: " + errorText(error) + ". The completed step was preserved.", "bad");
          finalizeBurst(latest, "ROLL_ABORTED");
        } else {
          releaseAborted("Burst was not placed: " + errorText(error));
        }
      }
    },
    [
      finalizeBurst,
      onNotice,
      pickBestCenterFeed,
      pickBestClusterFeed,
      placeStep,
      quoteOneTouchWithHygiene,
      releaseAborted,
      sessionRef,
      waitForStep2Trigger,
    ],
  );

  const fireBurst = useCallback(
    (activation: "auto" | "manual", symbol: string, tail: ParoliTail, triggerDrought: number) => {
      const session = sessionRef.current;
      if (!session || !connectedRef.current) {
        onConnect();
        return;
      }
      if (!aliveRef.current || execRef.current || coolingRef.current || burstRef.current || activeIdsRef.current.size > 0) return;
      if (activation === "auto" && !armedRef.current) return;
      const card = cardsRef.current[symbol];
      if (!card || !card.ready || !card.streaming) return;
      if (tail === "over" && !card.overAvailable) return;
      if (tail === "under" && !card.underAvailable) return;

      const progression = modeRef.current;
      const totalSteps = modeSteps(progression, stepsRef.current);
      const resolved = resolveActiveTier(
        selectedTierRef.current,
        autoVaultRef.current && progression === "adaptive_regime",
        pnlRef.current,
        baseRef.current,
      );
      const tier = resolved.tier;
      const base = clampStakeForTier(baseRef.current, tier, totalSteps);

      if (pnlRef.current >= tpRef.current) {
        showAdvisor("TP_HIT");
        return;
      }
      const stop = Math.abs(slRef.current);
      if (pnlRef.current - base < -stop - 0.01) {
        showAdvisor(step1WinsRef.current > 0 ? "SL_PARTIAL_WINS" : "SL_ZERO_WINS", base);
        return;
      }

      const current: ActiveBurst = {
        id: ++burstSeqRef.current,
        mode: progression,
        tier,
        step2Regime: progression === "cross_physics_smash" ? "momentum" : "chop",
        parachuteShield: progression === "adaptive_regime" && parachuteShieldRef.current,
        radarHopping: hoppingRef.current,
        symbol,
        tail,
        triggerDrought,
        totalSteps,
        reinvestPct: reinvestRef.current,
        baseStake: base,
        multiple: multipleRef.current,
        startedAt: Date.now(),
        step: 1,
        stepStake: base,
        stepPayout: 0,
        legs: [],
        armedStep2: false,
        step2Symbol: null,
        step2Kind: null,
        step2Metric: 0,
      };
      burstRef.current = current;
      execRef.current = true;
      setBurst(current);
      setExecuting(true);
      setPhase(
        "BURST LOCKED ON " +
          symbol +
          " · STEP 1 OF " +
          current.totalSteps +
          " (" +
          tierTailShort(tier, tail) +
          " · " +
          tier +
          "%)",
      );
      void executeBurst(current);
    },
    [executeBurst, onConnect, sessionRef, showAdvisor],
  );

  const scanForTrigger = useCallback(() => {
    if (!armedRef.current || !aliveRef.current || !connectedRef.current || execRef.current || coolingRef.current || burstRef.current || activeIdsRef.current.size > 0) {
      return;
    }
    const resolved = resolveActiveTier(
      selectedTierRef.current,
      autoVaultRef.current && modeRef.current === "adaptive_regime",
      pnlRef.current,
      baseRef.current,
    );
    const tier = resolved.tier;
    const activeThreshold = thresholdManualRef.current ? thresholdRef.current : TIER_DEFAULT_THRESHOLD[tier];
    const candidates: RadarDrought[] = [];
    let order = 0;
    for (const symbol of enabledRef.current) {
      const card = cardsRef.current[symbol];
      if (!card || !card.ready || !card.streaming) continue;
      const tierDrought = droughtForTier(card, tier);
      candidates.push({
        symbol,
        high: tierDrought.high,
        low: tierDrought.low,
        enabled: true,
        ready: true,
        overAvailable: card.overAvailable,
        underAvailable: card.underAvailable,
        order: order++,
        entropy: card.entropy,
        repeatRate: card.repeatRate,
        sampleCount: card.sampleCount,
      });
    }
    const trigger = findTrigger(candidates, activeThreshold, directionRef.current);
    if (!trigger) return;
    fireBurst("auto", trigger.symbol, trigger.tail, trigger.drought);
  }, [fireBurst]);

  useEffect(() => {
    scanRef.current = scanForTrigger;
  }, [scanForTrigger]);

  const buildStep2Cards = useCallback((): Step2RadarCard[] => {
    const pool: Step2RadarCard[] = [];
    const tier = activeTierRef.current;
    let order = 0;
    for (const symbol of enabledRef.current) {
      const card = cardsRef.current[symbol];
      if (!card || !card.ready || !card.streaming) continue;
      const tierDrought = droughtForTier(card, tier);
      pool.push({
        symbol,
        enabled: true,
        ready: true,
        order: order++,
        lowStreak: card.lowStreak,
        highStreak: card.highStreak,
        centerDrought: card.centerDrought,
        high: tierDrought.high,
        low: tierDrought.low,
      });
    }
    return pool;
  }, []);

  const scanForStep2 = useCallback(() => {
    const resolve = step2TriggerRef.current;
    const current = burstRef.current;
    if (!resolve || !current || !current.armedStep2) return;
    if (!aliveRef.current || !connectedRef.current) return;
    const trigger = pickStep2Trigger(buildStep2Cards(), current.mode, {
      clusterThreshold: clusterRef.current,
      centerThreshold: centerRef.current,
      droughtThreshold: thresholdRef.current,
      direction: directionRef.current,
    });
    if (!trigger) return;
    step2TriggerRef.current = null;
    resolve(trigger);
  }, [buildStep2Cards]);

  useEffect(() => {
    step2ScanRef.current = scanForStep2;
  }, [scanForStep2]);

  const fireStep2Now = useCallback(() => {
    const resolve = step2TriggerRef.current;
    const current = burstRef.current;
    if (!resolve || !current || !current.armedStep2) return;
    const trigger = pickStep2Trigger(buildStep2Cards(), current.mode, {
      clusterThreshold: clusterRef.current,
      centerThreshold: centerRef.current,
      droughtThreshold: thresholdRef.current,
      direction: directionRef.current,
      requireThreshold: false,
    });
    if (!trigger) {
      onNotice("No live feed is ready for Step 2 yet - keep scanning.", "bad");
      return;
    }
    step2TriggerRef.current = null;
    resolve(trigger);
  }, [buildStep2Cards, onNotice]);

  const abortStep2 = useCallback(() => {
    const resolve = step2TriggerRef.current;
    const current = burstRef.current;
    if (!current || !current.armedStep2) return;
    step2TriggerRef.current = null;
    if (resolve) resolve(null);
    setPhase("Step 2 cancelled - banked house money preserved");
  }, []);

  const handleTick = useCallback(
    (symbol: string, tick: Tick) => {
      if (!enabledRef.current.has(symbol) || !Number.isFinite(tick.quote) || tick.quote <= 0) return;
      const info = symbolsRef.current.find((item) => item.symbol === symbol);
      const existing = cardsRef.current[symbol];
      const decimals = info ? decimalsFromPip(info.pip) : (existing?.decimals ?? 2);
      const digit = digitFromQuote(tick.quote, decimals);
      if (digit === null) return;
      const seeding = seedBuffersRef.current.get(symbol);
      if (seeding) {
        if (seeding.ticks.length < 120) seeding.ticks.push({ epoch: tick.epoch, quote: tick.quote, digit });
        return;
      }
      const current = existing ?? emptyCard(symbol, info?.name ?? symbol, decimals);
      const advanced = advanceDrought(current, digit);
      const advancedTiers = advanceTierDrought(current, digit);
      const cluster = advanceCluster(current, digit);
      crossQuoteCacheRef.current[symbol] = [...(crossQuoteCacheRef.current[symbol] ?? []).slice(-119), tick.quote];
      const nextDigits = [...(digitWindowRef.current[symbol] ?? []).slice(-59), digit];
      digitWindowRef.current[symbol] = nextDigits;
      const quality = digitStreamQuality(nextDigits);
      const next: CardState = {
        ...current,
        ...advanced,
        ...advancedTiers,
        ...cluster,
        ...quality,
        quote: tick.quote,
        digit,
        decimals,
        ready: true,
        streaming: true,
        error: null,
      };
      commitCards({ ...cardsRef.current, [symbol]: next });
      scanRef.current();
      step2ScanRef.current();
    },
    [commitCards],
  );

  const loadSupport = useCallback(
    async (symbol: string, generation: number): Promise<void> => {
      const session = sessionRef.current;
      if (!session) return;
      try {
        const offers = await session.contractsFor(symbol);
        if (!aliveRef.current || generation !== radarGenerationRef.current || !enabledRef.current.has(symbol)) return;
        const types = new Set(offers.map((offer) => offer.contractType.toUpperCase()));
        updateCard(symbol, { overAvailable: types.has("DIGITOVER"), underAvailable: types.has("DIGITUNDER"), error: null });
      } catch (error) {
        if (aliveRef.current && generation === radarGenerationRef.current) {
          updateCard(symbol, { error: "tail check failed: " + errorText(error) });
        }
      }
    },
    [sessionRef, updateCard],
  );

  const stopSymbol = useCallback(
    (symbol: string) => {
      const id = radarSubsRef.current.get(symbol);
      radarSubsRef.current.delete(symbol);
      if (id) void sessionRef.current?.forget(id);
    },
    [sessionRef],
  );

  const startSymbol = useCallback(
    async (symbol: string): Promise<void> => {
      const session = sessionRef.current;
      if (!session || !connectedRef.current || !enabledRef.current.has(symbol)) return;
      if (radarSubsRef.current.has(symbol) || pendingSubsRef.current.has(symbol)) return;
      const generation = radarGenerationRef.current;
      const token = ++subscriptionSeqRef.current;
      pendingSubsRef.current.set(symbol, token);
      updateCard(symbol, { streaming: false, error: null });
      try {
        seedBuffersRef.current.set(symbol, { token, ticks: [] });
        let historyTicks: Tick[] = [];
        let seedError = "";
        try {
          const history = await session.history(symbol, 50, "ticks");
          historyTicks = history.filter((tick) => Number.isFinite(tick.quote) && tick.quote > 0).slice(-50);
        } catch (error) {
          seedError = errorText(error);
        }
        const buffered = seedBuffersRef.current.get(symbol);
        const bufferedTicks = buffered?.token === token ? buffered.ticks : [];
        if (buffered?.token === token) seedBuffersRef.current.delete(symbol);
        if (!aliveRef.current || generation !== radarGenerationRef.current || !enabledRef.current.has(symbol)) return;
        const info = symbolsRef.current.find((item) => item.symbol === symbol);
        const decimals = decimalsFromPip(info?.pip ?? 0.01);
        const live = cardsRef.current[symbol] ?? emptyCard(symbol, info?.name ?? symbol, decimals);
        let next: CardState;
        if (seedError) {
          next = { ...live, error: /rate[\s-]?limit/i.test(seedError) ? null : seedError || live.error };
          const cachedQuotes = [...(crossQuoteCacheRef.current[symbol] ?? [])];
          const cachedDigits = [...(digitWindowRef.current[symbol] ?? [])];
          for (const tick of bufferedTicks) {
            cachedQuotes.push(tick.quote);
            cachedDigits.push(tick.digit);
            next = {
              ...next,
              ...advanceDrought(next, tick.digit),
              ...advanceTierDrought(next, tick.digit),
              ...advanceCluster(next, tick.digit),
              quote: tick.quote,
              digit: tick.digit,
              decimals,
              ready: true,
            };
          }
          crossQuoteCacheRef.current[symbol] = cachedQuotes.slice(-120);
          digitWindowRef.current[symbol] = cachedDigits.slice(-60);
          next = { ...next, ...digitStreamQuality(digitWindowRef.current[symbol]) };
        } else {
          const quotes = historyTicks.map((tick) => tick.quote);
          const seededDigits = quotes.map((q) => digitFromQuote(q, decimals)).filter((d): d is number => d !== null);
          const seed = seedDroughts(quotes, decimals);
          const tierSeed = seedTierDroughts(quotes, decimals);
          const cluster = seedClusters(quotes, decimals);
          const lastQuote = historyTicks.length > 0 ? historyTicks[historyTicks.length - 1].quote : null;
          next = {
            ...live,
            ...seed,
            ...tierSeed,
            ...cluster,
            quote: lastQuote,
            digit: lastQuote === null ? null : digitFromQuote(lastQuote, decimals),
            decimals,
            ready: quotes.length > 0,
            streaming: false,
            error: null,
          };
          const mergedQuotes = [...quotes];
          const mergedDigits = [...seededDigits];
          const lastEpoch = historyTicks.length > 0 ? historyTicks[historyTicks.length - 1].epoch : 0;
          for (const tick of bufferedTicks) {
            if (lastEpoch > 0 && tick.epoch > 0 && tick.epoch <= lastEpoch) continue;
            mergedQuotes.push(tick.quote);
            mergedDigits.push(tick.digit);
            next = {
              ...next,
              ...advanceDrought(next, tick.digit),
              ...advanceTierDrought(next, tick.digit),
              ...advanceCluster(next, tick.digit),
              quote: tick.quote,
              digit: tick.digit,
              decimals,
              ready: true,
            };
          }
          crossQuoteCacheRef.current[symbol] = mergedQuotes.slice(-120);
          digitWindowRef.current[symbol] = mergedDigits.slice(-60);
          next = { ...next, ...digitStreamQuality(digitWindowRef.current[symbol]) };
        }
        commitCards({ ...cardsRef.current, [symbol]: next });
        scanRef.current();
        void loadSupport(symbol, generation);
        let subscriptionId = "";
        try {
          subscriptionId = await session.subscribeTicksFor(symbol);
        } catch (error) {
          if (isAlreadySubscribed(error)) {
            if (!aliveRef.current || generation !== radarGenerationRef.current || !enabledRef.current.has(symbol)) return;
            updateCard(symbol, { shared: true, streaming: true, ready: true, error: null });
            return;
          }
          throw error;
        }
        if (!aliveRef.current || generation !== radarGenerationRef.current || !enabledRef.current.has(symbol)) {
          if (subscriptionId) void session.forget(subscriptionId);
          return;
        }
        if (!subscriptionId) {
          updateCard(symbol, { error: "Deriv did not return a tick subscription id" });
          return;
        }
        radarSubsRef.current.set(symbol, subscriptionId);
        updateCard(symbol, { shared: false, streaming: true, error: null });
      } catch (error) {
        if (aliveRef.current && generation === radarGenerationRef.current && enabledRef.current.has(symbol)) {
          updateCard(symbol, { error: errorText(error), streaming: false });
          onNotice("Radar stream failed for " + symbol + ": " + errorText(error), "bad");
        }
      } finally {
        if (pendingSubsRef.current.get(symbol) === token) pendingSubsRef.current.delete(symbol);
        if (seedBuffersRef.current.get(symbol)?.token === token) seedBuffersRef.current.delete(symbol);
      }
    },
    [commitCards, loadSupport, onNotice, sessionRef, updateCard],
  );

  const scheduleStaggeredStarts = useCallback(
    (symbolList: readonly string[]) => {
      symbolList.forEach((symbol, index) => {
        if (index === 0) {
          void startSymbol(symbol);
          return;
        }
        const timer = window.setTimeout(() => {
          staggerTimersRef.current = staggerTimersRef.current.filter((id) => id !== timer);
          if (aliveRef.current && enabledRef.current.has(symbol)) {
            void startSymbol(symbol);
          }
        }, index * FEED_STAGGER_MS);
        staggerTimersRef.current.push(timer);
      });
    },
    [startSymbol],
  );

  const toggleSymbol = useCallback(
    (symbol: string) => {
      if (execRef.current || burstRef.current) {
        onNotice("Wait for the active burst to settle before changing the radar pool.", "bad");
        return;
      }
      const next = new Set(enabledRef.current);
      const removing = next.has(symbol);
      if (removing) next.delete(symbol);
      else next.add(symbol);
      enabledRef.current = next;
      setEnabled(next);
      if (removing) stopSymbol(symbol);
      else void startSymbol(symbol);
    },
    [onNotice, startSymbol, stopSymbol],
  );

  const toggleJump = useCallback(() => {
    if (execRef.current || burstRef.current) {
      onNotice("Wait for the active burst to settle before changing the radar pool.", "bad");
      return;
    }
    const next = !jumpRef.current;
    const nextEnabled = new Set(enabledRef.current);
    for (const symbol of JUMP_SYMBOLS) {
      if (next) nextEnabled.add(symbol);
      else nextEnabled.delete(symbol);
    }
    jumpRef.current = next;
    setJumpEnabled(next);
    enabledRef.current = nextEnabled;
    setEnabled(nextEnabled);
    if (next) {
      scheduleStaggeredStarts(JUMP_SYMBOLS);
    } else {
      for (const symbol of JUMP_SYMBOLS) stopSymbol(symbol);
    }
  }, [onNotice, scheduleStaggeredStarts, stopSymbol]);

  const armEngine = useCallback(() => {
    if (!connectedRef.current) {
      onConnect();
      return;
    }
    if (execRef.current || burstRef.current || activeIdsRef.current.size > 0) return;
    clearCooldown();
    armedRef.current = true;
    setArmed(true);
    setPhase(
      "Scanning " +
        enabledRef.current.size +
        " enabled symbols (" +
        activeTierRef.current +
        "% Step-1 · " +
        thresholdRef.current +
        " ticks)...",
    );
    scanRef.current();
  }, [clearCooldown, onConnect]);

  const requestArm = useCallback(() => {
    if (!connectedRef.current) {
      onConnect();
      return;
    }
    if (burstRef.current?.armedStep2) {
      abortStep2();
      return;
    }
    if (armedRef.current) {
      stopEngine("Sniper paused - radar still scanning visually");
      return;
    }
    if (execRef.current || burstRef.current) return;
    if (accountKind !== "demo" && !realOkRef.current) {
      setConfirmChecked(false);
      setConfirmIntent({ kind: "arm" });
      return;
    }
    armEngine();
  }, [abortStep2, accountKind, armEngine, onConnect, stopEngine]);

  const snipeNow = useCallback(
    (symbol: string) => {
      const card = cardsRef.current[symbol];
      if (!card || !card.ready || !card.streaming) {
        onNotice("That radar is still warming up.", "bad");
        return;
      }
      const tier = activeTierRef.current;
      const tierDrought = droughtForTier(card, tier);
      let tail = manualTail(directionRef.current, tierDrought.high, tierDrought.low);
      if (directionRef.current === "both") {
        if (tail === "over" && !card.overAvailable) tail = "under";
        if (tail === "under" && !card.underAvailable) tail = "over";
      }
      if ((tail === "over" && !card.overAvailable) || (tail === "under" && !card.underAvailable)) {
        onNotice("Deriv does not offer the selected digit tail on " + symbol + ".", "bad");
        return;
      }
      fireBurst("manual", symbol, tail, tail === "over" ? tierDrought.high : tierDrought.low);
    },
    [fireBurst, onNotice],
  );

  const requestSnipe = useCallback(
    (symbol: string) => {
      if (!connectedRef.current) {
        onConnect();
        return;
      }
      if (execRef.current || burstRef.current || coolingRef.current) return;
      if (accountKind !== "demo" && !realOkRef.current) {
        setConfirmChecked(false);
        setConfirmIntent({ kind: "snipe", symbol });
        return;
      }
      snipeNow(symbol);
    },
    [accountKind, onConnect, snipeNow],
  );

  const confirmReal = useCallback(() => {
    if (!confirmIntent || !confirmChecked) return;
    realOkRef.current = true;
    setRealOk(true);
    const intent = confirmIntent;
    setConfirmIntent(null);
    setConfirmChecked(false);
    if (intent.kind === "arm") armEngine();
    else snipeNow(intent.symbol);
  }, [armEngine, confirmChecked, confirmIntent, snipeNow]);

  const resetSession = useCallback(() => {
    if (execRef.current || burstRef.current || activeIdsRef.current.size > 0) return;
    stopEngine("Session reset - start when ready");
    pnlRef.current = 0;
    step1WinsRef.current = 0;
    step1MissesRef.current = 0;
    peakStepRef.current = 0;
    setPnl(0);
    setStep1Wins(0);
    setStep1Misses(0);
    setPeakStep(0);
    setBursts([]);
    setAdvisor(null);
  }, [stopEngine]);

  const applyMode = useCallback((mode: ProgressionMode) => {
    modeRef.current = mode;
    setProgressionMode(mode);
    const desiredSteps = mode === "adaptive_regime" ? 3 : modeAllowsThirdStep(mode) ? stepsRef.current : 2;
    stepsRef.current = desiredSteps;
    setSteps(desiredSteps);
    const cap = modeSteps(mode, desiredSteps);
    if (peakStepRef.current > cap) {
      peakStepRef.current = cap;
      setPeakStep(cap);
    }
  }, []);

  const applyTier = useCallback((tier: Step1Tier) => {
    selectedTierRef.current = tier;
    setStep1Tier(tier);
    const minStake = clampStakeForTier(baseRef.current, tier, modeSteps(modeRef.current, stepsRef.current));
    if (baseRef.current < minStake) {
      baseRef.current = minStake;
      setBaseStake(minStake);
    }
    if (!thresholdManualRef.current) {
      const nextThreshold = TIER_DEFAULT_THRESHOLD[tier];
      thresholdRef.current = nextThreshold;
      setThreshold(nextThreshold);
    }
  }, []);

  const enabledKey = useMemo(() => Array.from(enabled).sort().join("|"), [enabled]);
  const visibleSymbols = useMemo<string[]>(() => (jumpEnabled ? [...HZ_SYMBOLS, ...JUMP_SYMBOLS] : [...HZ_SYMBOLS]), [jumpEnabled]);

  const cardsView: RadarCardView[] = useMemo(
    () =>
      visibleSymbols.map((symbol) => {
        const info = symbols.find((item) => item.symbol === symbol);
        const state = cards[symbol];
        const decimals = state?.decimals ?? decimalsFromPip(info?.pip ?? 0.01);
        const tierDrought = state ? droughtForTier(state, activeTier) : { high: 0, low: 0 };
        const impulse = inspectSymbolImpulse(symbol, crossQuoteCacheRef.current[symbol] ?? []);
        return {
          symbol,
          name: info?.name ?? symbol,
          enabled: enabled.has(symbol),
          quote: state?.quote ?? null,
          digit: state?.digit ?? null,
          decimals,
          high: tierDrought.high,
          low: tierDrought.low,
          lowStreak: state?.lowStreak ?? 0,
          highStreak: state?.highStreak ?? 0,
          centerDrought: state?.centerDrought ?? 0,
          entropy: state?.entropy ?? 3.25,
          cleanDispersion: state?.cleanDispersion ?? true,
          impulseRatio: round2(impulse.impulseRatio),
          efficiencyRatio3: round2(impulse.efficiencyRatio3),
          momentumReady: impulse.qualifiesMomentum,
          ready: Boolean(state?.ready && state.streaming),
          overAvailable: state?.overAvailable ?? true,
          underAvailable: state?.underAvailable ?? true,
          shared: state?.shared ?? false,
          error: state?.error ?? null,
        };
      }),
    [activeTier, cards, enabled, symbols, visibleSymbols],
  );

  const burstView: BurstView | null = useMemo(() => {
    if (!burst) return null;
    const stepStates: Array<"won" | "lost" | "active" | "pending"> = Array.from({ length: burst.totalSteps }, (_, index) => {
      const stepLegs = burst.legs.filter((item) => item.step === index + 1);
      if (stepLegs.length > 0) {
        if (stepLegs.some((item) => item.status === "open")) return "active";
        return stepLegs.some((item) => item.status === "won") ? "won" : "lost";
      }
      return index + 1 === burst.step ? "active" : "pending";
    });
    return {
      symbol: burst.symbol,
      tail: burst.tail,
      tier: burst.tier,
      step: burst.step,
      totalSteps: burst.totalSteps,
      stepStake: burst.stepStake,
      stepPayout: burst.stepPayout,
      stepStates,
    };
  }, [burst]);

  const telemetry = useMemo(() => {
    const totalBursts = bursts.length;
    const winningBursts = bursts.filter((row) => row.profit > 0);
    const losingBursts = bursts.filter((row) => row.profit < 0);
    const step1Total = step1Wins + step1Misses;
    const step1WinRatePct = step1Total > 0 ? round2((step1Wins / step1Total) * 100) : Number(activeTier);
    const burstWinRatePct = totalBursts > 0 ? round2((winningBursts.length / totalBursts) * 100) : step1WinRatePct;

    const step2Entered = bursts.filter((row) => row.stepResults[0] === "WIN" && row.stepResults[1] !== "-" && row.stepResults[1] !== "ABORT");
    const step2NonLosing = step2Entered.filter((row) => row.profit >= 0);
    const step2ConversionPct =
      step2Entered.length > 0
        ? round2((step2NonLosing.length / step2Entered.length) * 100)
        : progressionMode === "paroli_cushion" || (progressionMode === "adaptive_regime" && (maxStepsForMode === 2 || parachuteShield))
          ? 100
          : 50;

    const expectedWinPayoff =
      plan.guaranteedNet !== plan.netProfit
        ? round2(0.8 * plan.guaranteedNet + 0.2 * plan.netProfit)
        : plan.netProfit;

    const avgWin =
      winningBursts.length > 0
        ? winningBursts.reduce((sum, row) => sum + row.profit, 0) / winningBursts.length
        : expectedWinPayoff;
    const avgLoss =
      losingBursts.length > 0
        ? Math.abs(losingBursts.reduce((sum, row) => sum + row.profit, 0) / losingBursts.length)
        : effectiveBaseStake;
    const winLossRatio = avgLoss > 0 ? round2(avgWin / avgLoss) : 0;

    const freeRolls = houseMoneyFreeRolls(pnl, effectiveBaseStake);
    return {
      totalBursts,
      winningCount: winningBursts.length,
      step1WinRatePct,
      burstWinRatePct,
      step2ConversionPct,
      avgWin: round2(avgWin),
      avgLoss: round2(avgLoss),
      winLossRatio,
      freeRolls,
    };
  }, [activeTier, bursts, effectiveBaseStake, maxStepsForMode, parachuteShield, plan.guaranteedNet, plan.netProfit, pnl, progressionMode, step1Misses, step1Wins]);

  const busy = executing || burst !== null;
  const snipeDisabled = !connected || busy || cooling;
  const activeRadarCount = cardsView.filter((card) => card.enabled && card.ready).length;
  const sourceLabel = preview ? "live proposal" : "calibrated multiple";
  const clampedPeakStep = Math.min(maxStepsForMode, peakStep);
  const minStakeInput = activeTier === "50" && maxStepsForMode <= 2 ? 0.36 : PAROLI_MIN_STAKE;

  useEffect(() => {
    document.title = "Multi-Symbol Paroli Sniper | Deriv Quant Platform";
    return () => {
      document.title = "Deriv Quant Platform";
    };
  }, []);

  useEffect(() => {
    bindContractListener(handleContract);
    return () => bindContractListener(null);
  }, [bindContractListener, handleContract]);

  useEffect(() => {
    const session = sessionRef.current;
    if (!connected || !session || !accountId || session.accountId !== accountId) return;
    aliveRef.current = true;
    const handler = (symbol: string, tick: Tick): void => {
      handleTick(symbol, tick);
    };
    session.onTickAny = handler;
    radarGenerationRef.current += 1;
    for (const timer of staggerTimersRef.current) window.clearTimeout(timer);
    staggerTimersRef.current = [];
    scheduleStaggeredStarts(Array.from(enabledRef.current));
    return () => {
      if (session.onTickAny === handler) session.onTickAny = null;
      radarGenerationRef.current += 1;
      for (const timer of staggerTimersRef.current) window.clearTimeout(timer);
      staggerTimersRef.current = [];
      for (const [symbol, id] of Array.from(radarSubsRef.current.entries())) {
        radarSubsRef.current.delete(symbol);
        void session.forget(id);
      }
      pendingSubsRef.current.clear();
      seedBuffersRef.current.clear();
    };
  }, [accountId, connected, handleTick, scheduleStaggeredStarts, sessionRef]);

  useEffect(() => {
    if (previousAccountRef.current === accountId) return;
    previousAccountRef.current = accountId;
    realOkRef.current = false;
    setRealOk(false);
    setConfirmIntent(null);
    setConfirmChecked(false);
    if (armedRef.current) stopEngine("Sniper paused after account change");
  }, [accountId, stopEngine]);

  useEffect(() => {
    if (connected) return;
    setConfirmIntent(null);
    setConfirmChecked(false);
    if (burstRef.current?.armedStep2) {
      const resolve = step2TriggerRef.current;
      step2TriggerRef.current = null;
      if (resolve) resolve(null);
      return;
    }
    if (burstRef.current || activeIdsRef.current.size > 0) {
      setPhase("Connection lost during burst - settlement lock held");
      return;
    }
    if (armedRef.current) {
      armedRef.current = false;
      setArmed(false);
      setPhase("Disconnected - reconnect and start the sniper when ready");
    }
  }, [connected]);

  useEffect(() => {
    if (isSlManual) return;
    const next = plan.autoStopLoss;
    slRef.current = next;
    setStopLoss(next);
  }, [isSlManual, plan.autoStopLoss]);

  useEffect(() => {
    if (isTpManual) return;
    const next = plan.autoTakeProfit;
    tpRef.current = next;
    setTakeProfit(next);
  }, [isTpManual, plan.autoTakeProfit, progressionMode, effectiveBaseStake, reinvestPct, steps, parachuteShield]);

  useEffect(() => {
    if (!connected) return;
    const session = sessionRef.current;
    if (!session) return;
    let cancelled = false;
    const refresh = async (): Promise<void> => {
      if (execRef.current || burstRef.current || activeIdsRef.current.size > 0) return;
      const symbol = Array.from(enabledRef.current).find((candidate) => {
        const card = cardsRef.current[candidate];
        if (!card || !card.ready || !card.streaming) return false;
        if (direction === "over") return card.overAvailable;
        if (direction === "under") return card.underAvailable;
        return card.overAvailable || card.underAvailable;
      });
      if (!symbol) {
        setPreview(null);
        return;
      }
      const previewCard = cardsRef.current[symbol];
      const tail: ParoliTail =
        direction === "under" ? "under" : direction === "over" ? "over" : previewCard?.overAvailable ? "over" : "under";
      const barriers = tierBarriers(activeTier);
      const stakeToQuote = clampStakeForTier(baseStake, activeTier, maxStepsForMode);
      try {
        const quote = await session.quote({
          symbol,
          contract: tail === "over" ? "DIGITOVER" : "DIGITUNDER",
          barrier: tail === "over" ? barriers.over : barriers.under,
          duration: 1,
          stake: stakeToQuote,
          currency,
        });
        if (cancelled) return;
        const next = round2(clamp(quote.payout / Math.max(PAROLI_MIN_STAKE, stakeToQuote), 1.01, 10));
        if (Number.isFinite(next) && next > 1) setPreview({ multiple: next });
      } catch {
        // Proposals are advisory only.
      }
    };
    void refresh();
    const timer = window.setInterval(() => {
      void refresh();
    }, PREVIEW_REFRESH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [accountId, activeTier, baseStake, connected, currency, direction, enabledKey, maxStepsForMode, sessionRef]);

  useEffect(() => {
    if (!burst) return;
    const guard = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [burst]);

  const downloadCsv = useCallback(() => {
    const header = [
      "Timestamp",
      "Mode",
      "Step 2 Symbol",
      "Step 2 Contract",
      "Symbol",
      "Tail",
      "Trigger Drought",
      "Step 1 Result",
      "Step 2 Result",
      "Step 3 Result",
      "Outcome",
      "Max Risk",
      "Net Burst P&L",
    ];
    const rows = bursts.map((row) => [
      new Date(row.time).toISOString(),
      PROGRESSION_LABEL[row.mode],
      row.step2Symbol ?? "",
      row.step2Contract ?? "",
      row.symbol,
      tierTailShort(row.tier, row.tail),
      row.triggerDrought,
      row.stepResults[0] ?? "-",
      row.stepResults[1] ?? "-",
      row.stepResults[2] ?? "-",
      OUTCOME_LABEL[row.outcome],
      row.maxRisk.toFixed(2),
      row.profit.toFixed(2),
    ]);
    const csv = [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "paroli-sniper-bursts.csv";
    anchor.click();
    URL.revokeObjectURL(url);
  }, [bursts]);

  return (
    <div className="min-h-full w-full overflow-x-hidden p-2.5 sm:p-4">
      <div className="mx-auto max-w-[1500px] min-w-0 space-y-3">
        <header className="rounded-lg border border-line bg-panel p-3 sm:p-4">
          <div className="flex flex-wrap items-start justify-between gap-3 sm:gap-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                <span className="rounded-full border border-emerald-400/40 bg-emerald-400/10 px-2 py-0.5 text-[9px] font-bold uppercase tracking-widest text-emerald-300">
                  Page 4 · Asymmetric Funnel
                </span>
                <span className="rounded-full border border-line px-2 py-0.5 text-[9px] font-semibold uppercase tracking-widest text-muted">
                  {activeTier}% Step-1 ({TIER_VIG_PCT[activeTier].toFixed(1)}% vig)
                </span>
                <span className="rounded-full border border-sky-400/30 bg-sky-400/10 px-2 py-0.5 text-[9px] font-semibold uppercase tracking-widest text-sky-300">
                  1 win clears {plan.floorLossesCleared.toFixed(1)}x–{plan.peakLossesCleared.toFixed(1)}x losses
                </span>
              </div>
              <h1 className="mt-2 text-lg font-semibold tracking-tight text-slate-100 sm:text-2xl">
                Multi-Symbol Paroli Sniper
              </h1>
              <p className="mt-1 max-w-2xl text-xs leading-relaxed text-muted">
                Entropy-gated Step-1 entries ({activeTier}% door-opener) cap principal risk at{" "}
                <span className="font-mono text-slate-200">${effectiveBaseStake.toFixed(2)}</span>, then compound settled
                house money (<span className="font-mono text-slate-300">is_sold = 1</span>) into a 10-Digit Cushion or
                Cross-Physics Smash so a single full win wipes out{" "}
                <span className="font-mono text-emerald-300">
                  {plan.floorLossesCleared.toFixed(1)}–{plan.peakLossesCleared.toFixed(1)} losses
                </span>
                .
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={
                  "rounded-full border px-2.5 py-1 text-[10px] font-semibold " +
                  (connected ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-300" : "border-line bg-ink/60 text-muted")
                }
              >
                <span className={"mr-1.5 inline-block h-1.5 w-1.5 rounded-full " + (connected ? "animate-pulse bg-emerald-400" : "bg-muted")} />
                {connected ? "WebSocket live" : "Disconnected"}
              </span>
              {!connected ? (
                <button
                  type="button"
                  onClick={onConnect}
                  className="rounded border border-accent bg-accent px-3 py-1.5 text-xs font-semibold text-ink hover:bg-accent/90"
                >
                  Connect
                </button>
              ) : null}
              <label className="flex items-center gap-1.5 text-[10px] text-muted">
                Account
                <select
                  value={accountId}
                  onChange={(event) => onAccountChange(event.target.value)}
                  disabled={busy || accounts.length === 0}
                  className="max-w-[165px] rounded border border-line bg-ink px-2 py-1 font-mono text-[10px] text-slate-200 outline-none focus:border-accent disabled:opacity-50"
                >
                  {accounts.length === 0 ? <option value="">No accounts</option> : null}
                  {accounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.label} · {account.kind.toUpperCase()}
                    </option>
                  ))}
                </select>
              </label>
              <span
                className={
                  "rounded border px-2 py-1 font-mono text-[10px] " +
                  (accountKind === "real" ? "border-danger/40 bg-danger/10 text-danger" : "border-line bg-ink/60 text-muted")
                }
              >
                {accountKind === "real" ? "REAL MONEY" : accountKind === "demo" ? "DEMO" : "ACCOUNT"}
              </span>
              <span className="rounded border border-line bg-ink/60 px-2 py-1 font-mono text-[10px] text-slate-200">
                {balance === null ? "-" : "$" + balance.toFixed(2)} {currency}
              </span>
            </div>
          </div>

          <div className={"mt-3 flex flex-wrap items-start justify-between gap-2 rounded border px-3 py-2 " + phaseTone(phase)}>
            <div className="flex min-w-0 items-start gap-2">
              <span
                className={
                  "mt-1 h-2 w-2 shrink-0 rounded-full " +
                  (armed ? "animate-pulse bg-emerald-400" : executing ? "animate-pulse bg-amber-400" : "bg-muted")
                }
              />
              <div className="min-w-0">
                <p className="text-[9px] font-bold uppercase tracking-widest">Engine phase</p>
                <p className="mt-0.5 break-words font-mono text-[11px]">{phase}</p>
              </div>
            </div>
            <span className="rounded-full border border-current/30 px-2 py-0.5 text-[9px] font-bold uppercase tracking-widest">
              {executing ? "LOCKED" : armed ? "ARMED · SCANNING" : "IDLE"}
            </span>
          </div>

          {/* Mobile-First Live Optimization & Microstructure Telemetry Strip */}
          <div className="mt-3 grid grid-cols-2 gap-2 lg:grid-cols-4" aria-label="Live optimization telemetry">
            <div className="min-w-0 rounded border border-line bg-ink/60 px-2.5 py-2">
              <p className="truncate text-[8px] font-bold uppercase tracking-widest text-muted">Step-1 Tier · Burst Win Rate</p>
              <div className="mt-1 flex flex-wrap items-baseline justify-between gap-1">
                <span className="font-mono text-sm font-semibold text-emerald-300">{telemetry.burstWinRatePct.toFixed(1)}%</span>
                <span className="rounded border border-emerald-400/40 bg-emerald-400/10 px-1.5 py-0.5 font-mono text-[9px] text-emerald-200">
                  {activeTier}% S1 ({telemetry.step1WinRatePct.toFixed(0)}%)
                </span>
              </div>
              <p className="mt-0.5 truncate text-[9px] text-muted">
                {telemetry.totalBursts > 0
                  ? telemetry.winningCount + "W / " + telemetry.totalBursts + " bursts · entropy-gated"
                  : vaultResolution.stage === "house_velocity"
                    ? "Stage 2 Velocity (30%)"
                    : "Entropy-gated " + activeTier + "% door-opener"}
              </p>
            </div>

            <div className="min-w-0 rounded border border-line bg-ink/60 px-2.5 py-2">
              <p className="truncate text-[8px] font-bold uppercase tracking-widest text-muted">Losses Cleared · Step-2 Conv</p>
              <div className="mt-1 flex flex-wrap items-baseline justify-between gap-1">
                <span className="font-mono text-sm font-semibold text-sky-300">{telemetry.winLossRatio.toFixed(2)}x W/L</span>
                <span className="font-mono text-[10px] text-slate-200">{telemetry.step2ConversionPct.toFixed(0)}% conv</span>
              </div>
              <p className="mt-0.5 truncate text-[9px] text-muted">
                1 win clears {plan.floorLossesCleared.toFixed(1)}x–{plan.peakLossesCleared.toFixed(1)}x (-${telemetry.avgLoss.toFixed(2)})
              </p>
            </div>

            <div className="min-w-0 rounded border border-line bg-ink/60 px-2.5 py-2">
              <p className="truncate text-[8px] font-bold uppercase tracking-widest text-muted">House-Money Free Rolls</p>
              <div className="mt-1 flex flex-wrap items-baseline justify-between gap-1">
                <span className={"font-mono text-sm font-semibold " + (telemetry.freeRolls > 0 ? "text-emerald-300" : "text-slate-200")}>
                  {telemetry.freeRolls} free {telemetry.freeRolls === 1 ? "burst" : "bursts"}
                </span>
                <span className="font-mono text-[9px] text-muted">floor(P&amp;L / ${effectiveBaseStake.toFixed(2)})</span>
              </div>
              <p className="mt-0.5 truncate text-[9px] text-muted">
                {parachuteShield && progressionMode === "adaptive_regime"
                  ? "Parachute ON: S1 locks $" + effectiveBaseStake.toFixed(2) + " principal"
                  : autoVaultShift && progressionMode === "adaptive_regime"
                    ? pnl >= vaultResolution.shiftTarget
                      ? "Velocity Vault UNLOCKED (>=$" + vaultResolution.shiftTarget.toFixed(2) + ")"
                      : "+$" + Math.max(0, vaultResolution.shiftTarget - pnl).toFixed(2) + " to 30% Velocity shift"
                    : "Principal cap: $" + effectiveBaseStake.toFixed(2) + "/burst"}
              </p>
            </div>

            <div className="min-w-0 rounded border border-line bg-ink/60 px-2.5 py-2">
              <p className="truncate text-[8px] font-bold uppercase tracking-widest text-muted">Active Step-2 Regime</p>
              <div className="mt-1 flex flex-wrap items-center justify-between gap-1">
                <span
                  className={
                    "truncate font-mono text-[11px] font-bold " +
                    (liveRegimeRoute.regime === "momentum" ? "text-amber-300" : "text-emerald-300")
                  }
                >
                  {liveRegimeRoute.regime === "momentum" ? "MOMENTUM -> CROSS-PHYSICS" : "CHOP -> 10-DIGIT CUSHION"}
                </span>
              </div>
              <p className="mt-0.5 truncate font-mono text-[9px] text-muted">
                {liveRegimeRoute.regime === "momentum"
                  ? liveRegimeRoute.symbol +
                    " · " +
                    liveRegimeRoute.impulseRatio.toFixed(2) +
                    "x ATR · ER " +
                    liveRegimeRoute.efficiencyRatio3.toFixed(2)
                  : liveRegimeRoute.symbol + " · 100% digits 0-9 (" + liveRegimeRoute.centerDrought + "t no 4/5)"}
              </p>
            </div>
          </div>
        </header>

        <div className="grid min-w-0 gap-3 xl:grid-cols-[minmax(0,1fr)_360px]">
          <div className="min-w-0 space-y-3">
            {burst?.armedStep2 ? (
              <div className="rounded-lg border border-emerald-400/60 bg-emerald-400/15 p-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[10px] font-bold uppercase tracking-widest text-emerald-200">House money armed</p>
                    <p className="mt-0.5 font-mono text-sm font-semibold text-emerald-100">
                      ${burst.stepPayout.toFixed(2)} READY FOR STEP 2 · SCANNING ACTIVE FEEDS...
                    </p>
                    <p className="mt-0.5 text-[9px] text-emerald-200/80">
                      {progressionMode === "paroli_cushion"
                        ? "Waiting for " + centerThreshold + " ticks without a 4 or 5 on any armed feed"
                        : progressionMode === "classic_tail"
                          ? "Waiting for a " + threshold + "-tick tail drought on any armed feed"
                          : "Waiting for " + clusterThreshold + " consecutive low (0-4) or high (5-9) ticks"}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={fireStep2Now}
                      className="rounded border border-emerald-300 bg-emerald-400 px-3 py-1.5 text-[11px] font-bold text-ink hover:bg-emerald-300"
                    >
                      Fire Step 2 Now
                    </button>
                    <button
                      type="button"
                      onClick={abortStep2}
                      className="rounded border border-emerald-400/50 px-3 py-1.5 text-[11px] font-semibold text-emerald-100 hover:bg-emerald-400/10"
                    >
                      Stop · bank it
                    </button>
                  </div>
                </div>
              </div>
            ) : null}

            <MultiSymbolRadarGrid
              cards={cardsView}
              threshold={threshold}
              tier={activeTier}
              burst={burstView}
              busy={busy}
              snipeDisabled={snipeDisabled}
              step2={{
                hopping: radarHopping,
                mode: progressionMode,
                clusterThreshold,
                centerThreshold,
                armed: Boolean(burst?.armedStep2),
              }}
              onToggle={toggleSymbol}
              onSnipe={requestSnipe}
            />

            <section className="min-w-0 rounded-lg border border-line bg-panel p-2.5 sm:p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold tracking-tight">Asymmetric payout ladder · house-money roll</h2>
                  <p className="text-[10px] text-muted">
                    Step 1 increases win frequency ({activeTier}%) while house-money compounding ensures 1 full win clears{" "}
                    {plan.floorLossesCleared.toFixed(1)}–{plan.peakLossesCleared.toFixed(1)} base losses.
                  </p>
                </div>
                <span className="rounded-full border border-line bg-ink/60 px-2 py-0.5 font-mono text-[10px] text-slate-200">
                  {multiple.toFixed(2)}x · {sourceLabel}
                </span>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-1.5">
                <span className="rounded-full border border-emerald-400/40 bg-emerald-400/10 px-2 py-0.5 text-[9px] font-semibold text-emerald-300">
                  {PROGRESSION_LABEL[progressionMode]}
                </span>
                <span className="rounded-full border border-sky-400/30 bg-sky-400/10 px-2 py-0.5 text-[9px] font-semibold text-sky-300">
                  Step-1 {activeTier}% ({tierTailShort(activeTier, direction === "under" ? "under" : "over")})
                </span>
                <span className="rounded-full border border-line px-2 py-0.5 text-[9px] text-muted">
                  {plan.totalSteps} steps · {plan.parachuteShield ? "Parachute Free-Shot" : plan.regime === "momentum" ? "Momentum Smash" : "Asymmetric Cushion Lock"}
                </span>
              </div>
              <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
                {plan.steps.map((step) => {
                  const isFinalStep = step.step === plan.totalSteps;
                  return (
                    <div
                      key={step.step}
                      className={
                        "min-w-0 rounded border p-2.5 " +
                        (step.step === 1 ? "border-sky-400/40 bg-sky-400/5" : "border-emerald-400/30 bg-emerald-400/5")
                      }
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[9px] font-bold uppercase tracking-widest text-muted">Step {step.step}</span>
                        <span
                          className={
                            "rounded-full px-1.5 py-0.5 text-[8px] font-bold uppercase tracking-wider " +
                            (step.step === 1 ? "bg-sky-400/15 text-sky-300" : "bg-emerald-400/15 text-emerald-300")
                          }
                        >
                          {step.step === 1 ? "base risk" : step.step === 2 && plan.parachuteShield ? "pure profit" : "house money"}
                        </span>
                      </div>
                      <div className="mt-2 font-mono text-lg text-slate-100">${step.stake.toFixed(2)}</div>
                      <div className="mt-1 space-y-0.5">
                        {step.legs.map((leg, index) => (
                          <p key={index} className="truncate font-mono text-[9px] text-slate-300">
                            {leg.label} · ${leg.stake.toFixed(2)} → ${leg.payout.toFixed(2)}
                          </p>
                        ))}
                      </div>
                      <div className="mt-1 font-mono text-[10px] text-emerald-300">
                        {isFinalStep && plan.guaranteedNet !== plan.netProfit
                          ? "+$" + plan.guaranteedNet.toFixed(2) + " lock · +$" + plan.netProfit.toFixed(2) + " overlap"
                          : "+$" + step.profit.toFixed(2) + " step gain"}
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                {[
                  ["Step-2 miss result", plan.step2MissLabel],
                  [
                    "Net burst profit",
                    plan.guaranteedNet !== plan.netProfit
                      ? "+$" + plan.guaranteedNet.toFixed(2) + " / +$" + plan.netProfit.toFixed(2)
                      : "+$" + plan.netProfit.toFixed(2),
                  ],
                  [
                    "Losses cleared / win",
                    plan.floorLossesCleared !== plan.peakLossesCleared
                      ? plan.floorLossesCleared.toFixed(1) + "x – " + plan.peakLossesCleared.toFixed(1) + "x"
                      : plan.peakLossesCleared.toFixed(1) + "x",
                  ],
                  ["Max cash risk", "$" + plan.maxRisk.toFixed(2)],
                ].map(([label, value]) => (
                  <div key={label} className="min-w-0 rounded border border-line bg-ink/50 px-2 py-1.5">
                    <p className="truncate text-[8px] uppercase tracking-widest text-muted">{label}</p>
                    <p className="mt-0.5 truncate font-mono text-[11px] text-slate-200">{value}</p>
                  </div>
                ))}
              </div>
            </section>
          </div>

          <aside className="min-w-0 space-y-3">
            <section className="rounded-lg border border-line bg-panel p-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold tracking-tight">Sniper control</h2>
                <span
                  className={
                    "rounded-full border px-2 py-0.5 text-[9px] font-bold uppercase tracking-widest " +
                    (armed ? "border-emerald-400/50 bg-emerald-400/10 text-emerald-300" : "border-line bg-ink/60 text-muted")
                  }
                >
                  {armed ? "armed" : "idle"}
                </span>
              </div>
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  onClick={requestArm}
                  disabled={!connected ? false : !armed && busy}
                  className={
                    "flex-1 rounded px-3 py-2 text-xs font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-50 " +
                    (armed
                      ? "border border-amber-400/50 bg-amber-400/10 text-amber-200 hover:bg-amber-400/15"
                      : "border border-accent bg-accent text-ink hover:bg-accent/90")
                  }
                >
                  {!connected ? "Connect to start" : armed ? "Pause sniper" : "Start sniper"}
                </button>
                <button
                  type="button"
                  onClick={resetSession}
                  disabled={busy}
                  className="rounded border border-line px-3 py-2 text-xs text-muted hover:text-slate-100 disabled:opacity-40"
                >
                  Reset
                </button>
              </div>
              <p className="mt-2 text-[10px] leading-relaxed text-muted">
                Entropy-gated auto mode filters out low-dispersion sticky digit traps before firing Step 1. Concurrency stays locked until
                every open contract ID confirms <span className="font-mono text-slate-300">is_sold = 1</span>.
              </p>
              <div className="mt-3 rounded border border-line bg-ink/50 p-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[10px] font-semibold text-slate-200">Jump indices</p>
                    <p className="text-[9px] text-muted">Optional JD10–JD100 feeds</p>
                  </div>
                  <button
                    type="button"
                    onClick={toggleJump}
                    disabled={busy || !symbols.some((item) => item.symbol.startsWith("JD"))}
                    className={
                      "shrink-0 rounded border px-2.5 py-1 text-[10px] font-semibold disabled:opacity-40 " +
                      (jumpEnabled
                        ? "border-emerald-400/50 bg-emerald-400/10 text-emerald-300"
                        : "border-line bg-ink text-muted hover:text-slate-100")
                    }
                  >
                    {jumpEnabled ? "Jump ON" : "Jump OFF"}
                  </button>
                </div>
                <p className="mt-1 text-[9px] text-muted">
                  {activeRadarCount} of {cardsView.length} visible radars live · staggered {FEED_STAGGER_MS}ms feed init.
                </p>
              </div>
            </section>

            <section className="rounded-lg border border-line bg-panel p-3">
              <h2 className="text-sm font-semibold tracking-tight">Burst configuration</h2>

              <div className="mt-3">
                <label className="block text-[9px] uppercase tracking-widest text-muted">
                  Progression mode
                  <select
                    value={progressionMode}
                    onChange={(event) => applyMode(event.target.value as ProgressionMode)}
                    disabled={busy}
                    className="mt-1 w-full rounded border border-line bg-ink px-2.5 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-accent disabled:opacity-50"
                  >
                    {PROGRESSION_MODES.map((mode) => (
                      <option key={mode} value={mode}>
                        {PROGRESSION_LABEL[mode]}
                        {mode === PAROLI_DEFAULT_MODE ? " (Default)" : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="mt-1.5 text-[9px] leading-relaxed text-muted">{PROGRESSION_HINT[progressionMode]}</p>
              </div>

              <div className="mt-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[9px] uppercase tracking-widest text-muted">Step-1 probability tier</p>
                  <span className="font-mono text-[9px] text-emerald-300">
                    active: {activeTier}% ({TIER_VIG_PCT[activeTier].toFixed(1)}% vig)
                  </span>
                </div>
                <div className="mt-1 grid grid-cols-3 gap-1 rounded border border-line bg-ink/60 p-1">
                  {STEP1_TIERS.map((tierOption) => (
                    <button
                      key={tierOption}
                      type="button"
                      onClick={() => applyTier(tierOption)}
                      disabled={busy}
                      className={
                        "rounded px-1.5 py-1.5 text-[10px] font-semibold disabled:opacity-50 " +
                        (step1Tier === tierOption ? "bg-accent text-ink" : "text-muted hover:text-slate-100")
                      }
                    >
                      {tierOption}% ({tierOption === "30" ? "O6/U3" : tierOption === "40" ? "O5/U4" : "O4/U5"})
                    </button>
                  ))}
                </div>

                {progressionMode === "adaptive_regime" ? (
                  <div className="mt-2 space-y-1.5">
                    <div className="flex items-center justify-between gap-2 rounded border border-line bg-ink/50 px-2 py-1.5">
                      <div className="min-w-0">
                        <p className="text-[10px] font-semibold text-slate-200">Two-Stage Velocity Vault</p>
                        <p className="text-[9px] text-muted">
                          {step1Tier === "50" ? "50%" : "40%"} until +${vaultResolution.shiftTarget.toFixed(2)}, then 30% High-Velocity
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          autoVaultRef.current = !autoVaultShift;
                          setAutoVaultShift(autoVaultRef.current);
                        }}
                        disabled={busy}
                        className={
                          "shrink-0 rounded border px-2 py-1 text-[10px] font-semibold disabled:opacity-40 " +
                          (autoVaultShift
                            ? "border-emerald-400/50 bg-emerald-400/10 text-emerald-300"
                            : "border-line bg-ink text-muted")
                        }
                      >
                        {autoVaultShift ? "Vault ON" : "Vault OFF"}
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-2 rounded border border-line bg-ink/50 px-2 py-1.5">
                      <div className="min-w-0">
                        <p className="text-[10px] font-semibold text-slate-200">Principal Parachute Shield</p>
                        <p className="text-[9px] text-muted">
                          Lock ${effectiveBaseStake.toFixed(2)} on S1 win ($0.00 loss if S2 misses; roll pure profit)
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          parachuteShieldRef.current = !parachuteShield;
                          setParachuteShield(parachuteShieldRef.current);
                        }}
                        disabled={busy}
                        className={
                          "shrink-0 rounded border px-2 py-1 text-[10px] font-semibold disabled:opacity-40 " +
                          (parachuteShield
                            ? "border-sky-400/50 bg-sky-400/10 text-sky-300"
                            : "border-line bg-ink text-muted")
                        }
                      >
                        {parachuteShield ? "Shield ON" : "Shield OFF"}
                      </button>
                    </div>
                  </div>
                ) : null}

                <p className="mt-1.5 rounded border border-line bg-ink/50 px-2 py-1.5 font-mono text-[9px] text-slate-300">
                  {(() => {
                    const estStep1Payout = round2(multiple * effectiveBaseStake);
                    const { deployable } = parachuteRollBudget(estStep1Payout, effectiveBaseStake, parachuteShield && progressionMode === "adaptive_regime");
                    const cushion = cushionStakeSplit(deployable, reinvestPct);
                    const cross = crossPhysicsStakeSplit(deployable, reinvestPct);
                    const tri = triCushionStakeSplit(estStep1Payout);
                    if (progressionMode === "adaptive_regime") {
                      if (liveRegimeRoute.regime === "momentum" && cross.dualLeg) {
                        return (
                          "Momentum S2: $" +
                          cross.digitStake.toFixed(2) +
                          " Over 3 + $" +
                          cross.touchStake.toFixed(2) +
                          " ONETOUCH" +
                          (maxStepsForMode >= 3 ? " -> S3 10-Digit Lock" : "")
                        );
                      }
                      if (maxStepsForMode >= 3) {
                        return (
                          "Funnel: S1 $" +
                          effectiveBaseStake.toFixed(2) +
                          " -> S2 $" +
                          deployable.toFixed(2) +
                          " Accel -> S3 Cushion (clears " +
                          plan.floorLossesCleared.toFixed(1) +
                          "x-" +
                          plan.peakLossesCleared.toFixed(1) +
                          "x losses)"
                        );
                      }
                      return (
                        "Chop S2: $" +
                        cushion.over3Stake.toFixed(2) +
                        " Over 3 + $" +
                        cushion.under6Stake.toFixed(2) +
                        " Under 6 (100% digits)"
                      );
                    }
                    if (progressionMode === "cross_physics_smash") {
                      return (
                        "Step 2 Split: $" +
                        cross.digitStake.toFixed(2) +
                        " Over 3 (1t) + $" +
                        cross.touchStake.toFixed(2) +
                        " ONETOUCH (5t)"
                      );
                    }
                    if (progressionMode === "tri_cushion") {
                      return tri.usable
                        ? "Step 2 Split: 3 x $" + tri.triLegStake.toFixed(2) + " (Over 2 + Under 7 + Over 4)"
                        : "Step 2 Fallback: $" + cushion.over3Stake.toFixed(2) + " Over 3 + $" + cushion.under6Stake.toFixed(2) + " Under 6";
                    }
                    return "Step 2 uses the " + PROGRESSION_LABEL[progressionMode] + " house-money ladder.";
                  })()}
                </p>
              </div>

              <div className="mt-2">
                <p className="text-[9px] uppercase tracking-widest text-muted">Direction</p>
                <div className="mt-1 grid grid-cols-3 gap-1 rounded border border-line bg-ink/60 p-1">
                  {(["both", "over", "under"] as const).map((value) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => {
                        directionRef.current = value;
                        setDirection(value);
                      }}
                      disabled={busy}
                      className={
                        "rounded px-1 py-1.5 text-[10px] font-semibold disabled:opacity-50 " +
                        (direction === value ? "bg-accent text-ink" : "text-muted hover:text-slate-100")
                      }
                    >
                      {value === "both"
                        ? "Both tails"
                        : value === "over"
                          ? tierTailShort(activeTier, "over")
                          : tierTailShort(activeTier, "under")}
                    </button>
                  ))}
                </div>
              </div>

              <div className="mt-2 grid grid-cols-2 gap-2">
                <Field label={"Drought threshold (" + (isThresholdManual ? "custom" : "auto") + ")"}>
                  <input
                    type="number"
                    min={PAROLI_MIN_THRESHOLD}
                    max={PAROLI_MAX_THRESHOLD}
                    step={1}
                    value={threshold}
                    disabled={busy}
                    onChange={(event) => {
                      const next = clampThreshold(Number(event.target.value));
                      thresholdRef.current = next;
                      thresholdManualRef.current = true;
                      setThreshold(next);
                      setIsThresholdManual(true);
                    }}
                    className={inputClass}
                  />
                </Field>
                <Field label={"Base stake (min $" + minStakeInput.toFixed(2) + ")"}>
                  <input
                    type="number"
                    min={minStakeInput}
                    step={0.01}
                    value={effectiveBaseStake}
                    disabled={busy}
                    onChange={(event) => {
                      const next = clampStakeForTier(Number(event.target.value), activeTier, maxStepsForMode);
                      baseRef.current = next;
                      setBaseStake(next);
                    }}
                    className={inputClass}
                  />
                </Field>
              </div>
              {isThresholdManual ? (
                <button
                  type="button"
                  onClick={() => {
                    thresholdManualRef.current = false;
                    setIsThresholdManual(false);
                    const calibrated = TIER_DEFAULT_THRESHOLD[activeTier];
                    thresholdRef.current = calibrated;
                    setThreshold(calibrated);
                  }}
                  disabled={busy}
                  className="mt-1.5 rounded border border-line px-2 py-0.5 text-[9px] text-muted hover:text-slate-100 disabled:opacity-40"
                >
                  Reset threshold to tier auto ({TIER_DEFAULT_THRESHOLD[activeTier]}t)
                </button>
              ) : null}

              <div className="mt-3 rounded border border-line bg-ink/50 p-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[10px] font-semibold text-slate-200">Step-2 radar hopping</p>
                    <p className="text-[9px] text-muted">
                      {progressionMode === "adaptive_regime"
                        ? "Auto-hops to strongest impulse, cluster, or center-drought feed."
                        : "Arm house money and scan all active feeds."}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      hoppingRef.current = !radarHopping;
                      setRadarHopping(hoppingRef.current);
                    }}
                    disabled={busy}
                    className={
                      "shrink-0 rounded border px-2.5 py-1 text-[10px] font-semibold disabled:opacity-40 " +
                      (radarHopping ? "border-emerald-400/50 bg-emerald-400/10 text-emerald-300" : "border-line bg-ink text-muted")
                    }
                  >
                    {radarHopping ? "Radar ON" : "Radar OFF"}
                  </button>
                </div>
                {radarHopping && progressionMode !== "adaptive_regime" ? (
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    {progressionMode !== "paroli_cushion" ? (
                      <Field label="Cluster threshold (ticks)">
                        <input
                          type="number"
                          min={PAROLI_MIN_CLUSTER}
                          max={PAROLI_MAX_CLUSTER}
                          step={1}
                          value={clusterThreshold}
                          disabled={busy}
                          onChange={(event) => {
                            const next = clampCluster(Number(event.target.value));
                            clusterRef.current = next;
                            setClusterThreshold(next);
                          }}
                          className={inputClass}
                        />
                      </Field>
                    ) : null}
                    {progressionMode === "paroli_cushion" ? (
                      <Field label="Center drought threshold">
                        <input
                          type="number"
                          min={PAROLI_MIN_CENTER}
                          max={PAROLI_MAX_CENTER}
                          step={1}
                          value={centerThreshold}
                          disabled={busy}
                          onChange={(event) => {
                            const next = clampCenter(Number(event.target.value));
                            centerRef.current = next;
                            setCenterThreshold(next);
                          }}
                          className={inputClass}
                        />
                      </Field>
                    ) : null}
                  </div>
                ) : null}
              </div>

              <div className="mt-2">
                <p className="text-[9px] uppercase tracking-widest text-muted">Paroli depth</p>
                <div className="mt-1 grid grid-cols-2 gap-1 rounded border border-line bg-ink/60 p-1">
                  <button
                    type="button"
                    onClick={() => {
                      stepsRef.current = 2;
                      setSteps(2);
                      if (peakStepRef.current > 2) {
                        peakStepRef.current = 2;
                        setPeakStep(2);
                      }
                    }}
                    disabled={busy}
                    className={
                      "rounded px-2 py-1.5 text-[10px] font-semibold disabled:opacity-50 " +
                      (maxStepsForMode === 2 ? "bg-accent text-ink" : "text-muted hover:text-slate-100")
                    }
                  >
                    2-step quick lock
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      stepsRef.current = 3;
                      setSteps(3);
                    }}
                    disabled={busy || !modeAllowsThirdStep(progressionMode)}
                    className={
                      "rounded px-2 py-1.5 text-[10px] font-semibold disabled:opacity-50 " +
                      (maxStepsForMode === 3 ? "bg-accent text-ink" : "text-muted hover:text-slate-100")
                    }
                  >
                    3-step asymmetric
                  </button>
                </div>
              </div>

              <div className="mt-2">
                <div className="flex items-center justify-between text-[9px] uppercase tracking-widest text-muted">
                  <span>Reinvestment</span>
                  <span className="font-mono text-[10px] text-slate-200">{reinvestPct}%</span>
                </div>
                <input
                  type="range"
                  min={75}
                  max={100}
                  step={1}
                  value={reinvestPct}
                  disabled={busy}
                  onChange={(event) => {
                    const next = clampReinvestPct(Number(event.target.value));
                    reinvestRef.current = next;
                    setReinvestPct(next);
                  }}
                  className="mt-2 w-full accent-emerald-400 disabled:opacity-50"
                />
                <div className="flex justify-between font-mono text-[9px] text-muted">
                  <span>75% (skim cushion)</span>
                  <span>100% (full roll)</span>
                </div>
              </div>
            </section>

            <section className="rounded-lg border border-line bg-panel p-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold tracking-tight">Risk controls</h2>
                <span className="rounded-full border border-line bg-ink/60 px-2 py-0.5 text-[9px] uppercase tracking-widest text-muted">
                  {isSlManual ? "Custom SL" : "Auto SL"} · {isTpManual ? "Custom TP" : "Auto TP"}
                </span>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <Field label="Stop loss (USD)">
                  <input
                    type="number"
                    min={0}
                    step={0.05}
                    value={stopLoss}
                    disabled={busy}
                    onChange={(event) => {
                      const next = round2(Math.max(0, Number(event.target.value)));
                      slRef.current = next;
                      setStopLoss(next);
                      setIsSlManual(true);
                    }}
                    className={inputClass}
                  />
                </Field>
                <Field label="Take profit (USD)">
                  <input
                    type="number"
                    min={0}
                    step={0.25}
                    value={takeProfit}
                    disabled={busy}
                    onChange={(event) => {
                      const next = round2(Math.max(0, Number(event.target.value)));
                      tpRef.current = next;
                      setTakeProfit(next);
                      setIsTpManual(true);
                    }}
                    className={inputClass}
                  />
                </Field>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setIsSlManual(false);
                    slRef.current = plan.autoStopLoss;
                    setStopLoss(plan.autoStopLoss);
                  }}
                  disabled={busy || !isSlManual}
                  className="rounded border border-line px-2 py-1 text-[9px] text-muted hover:text-slate-100 disabled:opacity-40"
                >
                  Reset SL to auto
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsTpManual(false);
                    tpRef.current = plan.autoTakeProfit;
                    setTakeProfit(plan.autoTakeProfit);
                  }}
                  disabled={busy || !isTpManual}
                  className="rounded border border-line px-2 py-1 text-[9px] text-muted hover:text-slate-100 disabled:opacity-40"
                >
                  Reset TP to auto
                </button>
              </div>
              <p className="mt-2 text-[9px] leading-relaxed text-muted">
                Auto SL = {PAROLI_SL_MULTIPLE} × base (${plan.autoStopLoss.toFixed(2)}). Auto TP = {PAROLI_TP_MULTIPLE} × target burst profit
                (${plan.autoTakeProfit.toFixed(2)}). Zero Martingale: Step-1 stake never increases after a loss.
              </p>
            </section>

            <section className="rounded-lg border border-line bg-panel p-3">
              <h2 className="text-sm font-semibold tracking-tight">Session telemetry</h2>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <div className="rounded border border-line bg-ink/50 px-2 py-1.5">
                  <p className="text-[8px] uppercase tracking-widest text-muted">Session P&amp;L</p>
                  <p className={"mt-0.5 font-mono text-sm " + (pnl >= 0 ? "text-emerald-300" : "text-danger")}>
                    {signedMoney(pnl, currency)}
                  </p>
                </div>
                <div className="rounded border border-line bg-ink/50 px-2 py-1.5">
                  <p className="text-[8px] uppercase tracking-widest text-muted">Step 1 W / L</p>
                  <p className="mt-0.5 font-mono text-sm text-slate-200">
                    {step1Wins} / {step1Misses}
                  </p>
                </div>
                <div className="rounded border border-line bg-ink/50 px-2 py-1.5">
                  <p className="text-[8px] uppercase tracking-widest text-muted">Peak step</p>
                  <p className="mt-0.5 font-mono text-sm text-slate-200">
                    {clampedPeakStep} / {maxStepsForMode}
                  </p>
                </div>
                <div className="rounded border border-line bg-ink/50 px-2 py-1.5">
                  <p className="text-[8px] uppercase tracking-widest text-muted">Bursts logged</p>
                  <p className="mt-0.5 font-mono text-sm text-slate-200">{bursts.length}</p>
                </div>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2 text-[9px] text-muted">
                <div className="rounded border border-line px-2 py-1">
                  To TP: <span className="font-mono text-slate-300">${Math.max(0, takeProfit - pnl).toFixed(2)}</span>
                </div>
                <div className="rounded border border-line px-2 py-1">
                  To SL: <span className="font-mono text-slate-300">${Math.max(0, stopLoss + pnl).toFixed(2)}</span>
                </div>
              </div>
            </section>
          </aside>
        </div>

        <section className="min-w-0 rounded-lg border border-line bg-panel p-2.5 sm:p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold tracking-tight">Grouped burst history</h2>
              <p className="text-[10px] text-muted">
                Settled bursts only (<span className="font-mono">is_sold = 1</span> on all legs). P&amp;L reflects exact summed contract payouts.
              </p>
            </div>
            <button
              type="button"
              onClick={downloadCsv}
              disabled={bursts.length === 0}
              className="rounded border border-line px-2.5 py-1.5 text-[10px] font-semibold text-muted hover:text-slate-100 disabled:opacity-40"
            >
              Export CSV
            </button>
          </div>
          {bursts.length === 0 ? (
            <p className="mt-3 rounded border border-dashed border-line px-3 py-6 text-center text-[11px] text-muted">
              No settled bursts yet. Start the sniper or press Snipe on a live radar card.
            </p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[840px] text-left text-[11px]">
                <thead className="text-[9px] uppercase tracking-widest text-muted">
                  <tr className="border-b border-line">
                    <th className="py-1.5 pr-2 font-medium">Time</th>
                    <th className="py-1.5 pr-2 font-medium">Mode</th>
                    <th className="py-1.5 pr-2 font-medium">Step 2 Symbol</th>
                    <th className="py-1.5 pr-2 font-medium">Step 2 Contract</th>
                    <th className="py-1.5 pr-2 font-medium">Symbol</th>
                    <th className="py-1.5 pr-2 font-medium">Tail</th>
                    <th className="py-1.5 pr-2 font-medium">Trigger</th>
                    <th className="py-1.5 pr-2 font-medium">Step chain</th>
                    <th className="py-1.5 pr-2 font-medium">Outcome</th>
                    <th className="py-1.5 pr-2 text-right font-medium">Max risk</th>
                    <th className="py-1.5 text-right font-medium">Net burst P&amp;L</th>
                  </tr>
                </thead>
                <tbody>
                  {bursts.map((row) => {
                    const tone = outcomeTone(row.outcome);
                    const badgeClass =
                      tone === "win" ? "text-emerald-300" : tone === "neutral" ? "text-amber-300" : "text-danger";
                    return (
                      <tr key={row.id} className="border-b border-line/60 last:border-0">
                        <td className="py-1.5 pr-2 font-mono text-[10px] text-muted">
                          {new Date(row.time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                        </td>
                        <td className="py-1.5 pr-2 text-[9px] font-semibold text-slate-300">
                          {PROGRESSION_LABEL[row.mode]} · {row.tier}%
                        </td>
                        <td className="py-1.5 pr-2 font-mono text-slate-200">{row.step2Symbol ?? "-"}</td>
                        <td className="py-1.5 pr-2 text-[9px] text-slate-300">{row.step2Contract ?? "-"}</td>
                        <td className="py-1.5 pr-2 font-mono text-slate-200">{row.symbol}</td>
                        <td className="py-1.5 pr-2 text-slate-300">{tierTailLabel(row.tier, row.tail)}</td>
                        <td className="py-1.5 pr-2 font-mono text-slate-300">{row.triggerDrought} ticks</td>
                        <td className="py-1.5 pr-2">
                          <div className="flex flex-wrap gap-1">
                            {row.stepResults.map((result, index) => (
                              <span
                                key={index}
                                className={
                                  "rounded border px-1.5 py-0.5 font-mono text-[8px] " +
                                  (result === "WIN"
                                    ? "border-emerald-400/50 bg-emerald-400/10 text-emerald-300"
                                    : result === "PARTIAL"
                                      ? "border-sky-400/50 bg-sky-400/10 text-sky-300"
                                      : result === "LOSS"
                                        ? "border-danger/50 bg-danger/10 text-danger"
                                        : result === "ABORT"
                                          ? "border-amber-400/50 bg-amber-400/10 text-amber-300"
                                          : "border-line bg-ink/60 text-muted")
                                }
                              >
                                {index + 1}:{result}
                              </span>
                            ))}
                          </div>
                        </td>
                        <td className={"py-1.5 pr-2 text-[10px] font-semibold " + badgeClass}>{OUTCOME_LABEL[row.outcome]}</td>
                        <td className="py-1.5 pr-2 text-right font-mono text-slate-300">${row.maxRisk.toFixed(2)}</td>
                        <td className={"py-1.5 text-right font-mono " + (row.profit >= 0 ? "text-emerald-300" : "text-danger")}>
                          {signedMoney(row.profit, currency)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <footer className="rounded-lg border border-line bg-panel p-3 text-[10px] leading-relaxed text-muted">
          <p>
            <span className="font-semibold text-slate-300">Risk disclosure.</span> Digit and barrier contracts carry a house margin (2.2%–3.4% on
            1HZ digit contracts); asymmetric Paroli and cushion splits reshape win frequency and variance without removing the house edge.
            Run on Demo first, keep base stake bounded, and never treat a drought as a guarantee.
          </p>
        </footer>
      </div>

      {confirmIntent ? (
        <Modal title="Real account confirmation" onClose={() => setConfirmIntent(null)}>
          <div className="mt-3 rounded border border-danger/40 bg-danger/10 p-3 text-[11px] leading-relaxed text-slate-200">
            <p className="font-semibold text-danger">This will place real-money contracts.</p>
            <p className="mt-1">
              You are about to {confirmIntent.kind === "arm" ? "arm the automatic scanner" : "snipe " + confirmIntent.symbol} on the selected
              real account. Each burst risks the base stake of{" "}
              <span className="font-mono text-slate-100">
                ${effectiveBaseStake.toFixed(2)} {currency}
              </span>
              , and automated house-money steps continue once Step 1 settles.
            </p>
            <ul className="mt-2 list-disc space-y-1 pl-4 text-[10px] text-muted">
              <li>
                The radar lock stays held until every bought contract reports <span className="font-mono">is_sold = 1</span>.
              </li>
              <li>Automatic stop loss and take profit are enforced only after a burst settles.</li>
              <li>You can pause the scanner, but an active burst is never interrupted by the pause button.</li>
            </ul>
          </div>
          <label className="mt-3 flex items-start gap-2 rounded border border-line bg-ink/50 p-2 text-[10px] leading-relaxed text-slate-200">
            <input type="checkbox" checked={confirmChecked} onChange={(event) => setConfirmChecked(event.target.checked)} className="mt-0.5" />
            <span>I understand this uses real funds and that synthetic options contracts carry a negative expected value.</span>
          </label>
          <div className="mt-3 flex justify-end gap-2">
            <button type="button" onClick={() => setConfirmIntent(null)} className="rounded border border-line px-3 py-1.5 text-xs text-muted hover:text-slate-100">
              Cancel
            </button>
            <button
              type="button"
              onClick={confirmReal}
              disabled={!confirmChecked}
              className="rounded border border-danger bg-danger px-3 py-1.5 text-xs font-semibold text-ink hover:bg-danger/90 disabled:opacity-40"
            >
              Confirm real money
            </button>
          </div>
        </Modal>
      ) : null}

      <SessionAdvisorModal
        open={advisor !== null}
        state={advisor}
        currency={currency}
        onDismiss={() => setAdvisor(null)}
        onReset={resetSession}
        variant="paroli"
      />
    </div>
  );
}
