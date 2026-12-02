import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactElement } from "react";
import type { Account, DerivSession, Quote, QuoteRequest, SymbolInfo, Tick } from "@/deriv";
import CombinatorialMeshCanvas from "@/components/CombinatorialMeshCanvas";
import {
  COMBINATORIAL_MIN_STAKE,
  COMBINATORIAL_READY_TICKS,
  COMBINATORIAL_SHIELDS,
  COMBINATORIAL_SIGNAL_DROUGHT,
  COMBINATORIAL_SYMBOLS,
  analyzeDigitProfile,
  buildCombinatorialAuditCsv,
  buildCombinatorialPlan,
  chooseDefaultShield,
  chooseEligibleSymbol,
  coldCooldownRemaining,
  decimalsForPip,
  matchLegStake,
  nextMartingaleState,
  rankMeshDigits,
  roundMoney,
  selectLowestVigShield,
  sessionCircuitBreaker,
  settleColdSymbolRound,
  shieldLegStake,
  updateTrailingProfitState,
} from "@/utils/combinatorialMeshMath";
import type {
  CombinatorialPlan,
  CombinatorialSettings,
  CombinatorialSymbol,
  DigitProfile,
  MatchCount,
  MeshLegPlan,
  ShieldKey,
  SymbolColdState,
  TrailingProfitState,
} from "@/utils/combinatorialMeshMath";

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

type SymbolChoice = "AUTO" | CombinatorialSymbol;
interface LiveLeg extends MeshLegPlan {
  contractId: number;
  watchId: string;
  buyPrice: number;
  payout: number;
  collected: number;
  isSold: boolean;
}
interface ActiveRound {
  id: number;
  symbol: CombinatorialSymbol;
  selectionMode: CombinatorialSettings["matchSelectionMode"];
  plan: CombinatorialPlan;
  legs: LiveLeg[];
  settledDigit: number | null;
  startedAt: number;
}
interface FeedView {
  symbol: CombinatorialSymbol;
  profile: DigitProfile;
  spot: number | null;
  error: string | null;
}
interface AuditRow {
  timestamp: string;
  mode: string;
  symbol: string;
  activeLegs: string;
  settledDigit: number | null;
  jackpotHits: number;
  totalOutlay: number;
  netRoundPnl: number;
}

const DEFAULT_SETTINGS: CombinatorialSettings = {
  matchCount: 3,
  baseStake: COMBINATORIAL_MIN_STAKE,
  shieldStake: COMBINATORIAL_MIN_STAKE,
  martingaleEnabled: false,
  martingaleMultiplier: 1.5,
  maxMartingaleSteps: 3,
  matchSelectionMode: "hot",
  doubleJackpotLock: true,
  proportionalShield: false,
  barrierOptimizer: true,
  coldSymbolRotation: true,
  trailingProfitLock: false,
  stopLoss: 2.45,
  takeProfit: 2.8,
};

function emptyProfile(symbol: string, decimals: number): DigitProfile {
  return analyzeDigitProfile(symbol, [], decimals);
}

function mergeTickHistory(previous: readonly Tick[], incoming: readonly Tick[], limit = 100): Tick[] {
  const byEpoch = new Map<number, Tick>();
  for (const tick of previous) if (Number.isFinite(tick.quote) && tick.quote > 0) byEpoch.set(tick.epoch, tick);
  for (const tick of incoming) if (Number.isFinite(tick.quote) && tick.quote > 0) byEpoch.set(tick.epoch, tick);
  return [...byEpoch.values()].sort((a, b) => a.epoch - b.epoch).slice(-limit);
}

function framePayload(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "object" || raw === null) return null;
  const root = raw as Record<string, unknown>;
  const payload = root.proposal_open_contract;
  return typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : root;
}

function payoutValue(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function exitDigit(payload: Record<string, unknown>, decimals: number): number | null {
  for (const key of ["exit_tick_display_value", "current_spot_display_value"]) {
    const display = payload[key];
    if (typeof display === "string" && display.trim() !== "") {
      const digit = Number(display.trim().slice(-1));
      if (Number.isInteger(digit) && digit >= 0 && digit <= 9) return digit;
    }
  }
  const quote = payoutValue(payload.exit_tick ?? payload.exit_spot ?? payload.current_spot);
  if (quote <= 0) return null;
  const text = quote.toFixed(decimals);
  const digit = Number(text.slice(-1));
  return Number.isInteger(digit) && digit >= 0 && digit <= 9 ? digit : null;
}

function Toggle({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}): ReactElement {
  return (
    <label className="flex min-h-14 items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/80 px-3 py-2">
      <span className="min-w-0">
        <span className="block text-xs font-semibold text-slate-100">{label}</span>
        <span className="mt-0.5 block text-[10px] leading-snug text-slate-400">{hint}</span>
      </span>
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="h-4 w-4 shrink-0 accent-emerald-400"
      />
    </label>
  );
}

export default function CombinatorialMeshPage({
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
  const currencyRef = useRef(currency || "USD");
  const accountIdRef = useRef(accountId);
  const settingsRef = useRef<CombinatorialSettings>(DEFAULT_SETTINGS);
  const armedRef = useRef(false);
  const pausedRef = useRef(false);
  const execRef = useRef(false);
  const historiesRef = useRef<Map<CombinatorialSymbol, Tick[]>>(new Map());
  const profilesRef = useRef<Map<CombinatorialSymbol, DigitProfile>>(new Map());
  const subscriptionsRef = useRef<Map<CombinatorialSymbol, string>>(new Map());
  const feedGenerationRef = useRef(0);
  const activeRoundRef = useRef<ActiveRound | null>(null);
  const activeContractIdsRef = useRef<Set<number>>(new Set());
  const finalizingRoundsRef = useRef<Set<number>>(new Set());
  const roundCounterRef = useRef(0);
  const martingaleRef = useRef({ step: 0 });
  const coldLedgerRef = useRef(new Map<string, SymbolColdState>());
  const trailingRef = useRef<TrailingProfitState>({ peakPnl: 0, armed: false, triggered: false });
  const pnlRef = useRef(0);
  const peakPnlRef = useRef(0);
  const auditRef = useRef<AuditRow[]>([]);
  const jackpotHitsRef = useRef(0);
  const cooldownUntilRef = useRef(0);
  const maybeAutoFireRef = useRef<() => void>(() => undefined);
  const realAcknowledgedRef = useRef(false);
  const settleTimerRef = useRef<number | null>(null);
  const pendingRealActionRef = useRef<{ type: "arm" } | { type: "fire"; symbol: CombinatorialSymbol } | null>(null);

  const [matchCount, setMatchCount] = useState<MatchCount>(DEFAULT_SETTINGS.matchCount);
  const [baseStake, setBaseStake] = useState(DEFAULT_SETTINGS.baseStake);
  const [shieldBaseStake, setShieldBaseStake] = useState(DEFAULT_SETTINGS.shieldStake);
  const [martingaleEnabled, setMartingaleEnabled] = useState(false);
  const [martingaleMultiplier, setMartingaleMultiplier] = useState<1.5 | 2>(1.5);
  const [maxMartingaleSteps, setMaxMartingaleSteps] = useState(3);
  const [longestDrought, setLongestDrought] = useState(false);
  const [doubleJackpotLock, setDoubleJackpotLock] = useState(true);
  const [proportionalShield, setProportionalShield] = useState(false);
  const [barrierOptimizer, setBarrierOptimizer] = useState(true);
  const [coldSymbolRotation, setColdSymbolRotation] = useState(true);
  const [trailingProfitLock, setTrailingProfitLock] = useState(false);
  const [stopLoss, setStopLoss] = useState(2.45);
  const [takeProfit, setTakeProfit] = useState(2.8);
  const [symbolChoice, setSymbolChoice] = useState<SymbolChoice>("AUTO");
  const [focusSymbol, setFocusSymbol] = useState<CombinatorialSymbol>("1HZ100V");
  const [profiles, setProfiles] = useState<FeedView[]>(() =>
    COMBINATORIAL_SYMBOLS.map((symbol) => {
      const decimals = 2;
      const profile = emptyProfile(symbol, decimals);
      profilesRef.current.set(symbol, profile);
      historiesRef.current.set(symbol, []);
      return { symbol, profile, spot: null, error: null };
    }),
  );
  const [armed, setArmed] = useState(false);
  const [paused, setPaused] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(true);
  const [activeRound, setActiveRound] = useState<ActiveRound | null>(null);
  const [coldLedger, setColdLedger] = useState(coldLedgerRef.current);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [sessionPnl, setSessionPnl] = useState(0);
  const [martingaleStep, setMartingaleStep] = useState(0);
  const [jackpotHits, setJackpotHits] = useState(0);
  const [phase, setPhase] = useState("Connect Deriv to seed five 1-second synthetic feeds.");
  const [expectedPayout, setExpectedPayout] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [realAcknowledged, setRealAcknowledged] = useState(false);
  const [confirmReal, setConfirmReal] = useState(false);

  const settings: CombinatorialSettings = {
    matchCount,
    baseStake,
    shieldStake: shieldBaseStake,
    martingaleEnabled,
    martingaleMultiplier,
    maxMartingaleSteps,
    matchSelectionMode: longestDrought ? "longest-drought" : "hot",
    doubleJackpotLock,
    proportionalShield,
    barrierOptimizer,
    coldSymbolRotation,
    trailingProfitLock,
    stopLoss,
    takeProfit,
  };
  settingsRef.current = settings;
  connectedRef.current = connected;
  accountKindRef.current = accountKind;
  currencyRef.current = currency || "USD";
  accountIdRef.current = accountId;
  armedRef.current = armed;
  pausedRef.current = paused;

  const decimalsFor = useCallback((symbol: CombinatorialSymbol): number => {
    const info = symbols.find((item) => item.symbol === symbol);
    return info?.pip ? decimalsForPip(info.pip) : 2;
  }, [symbols]);

  const publishProfile = useCallback((symbol: CombinatorialSymbol) => {
    const decimals = decimalsFor(symbol);
    const history = historiesRef.current.get(symbol) ?? [];
    const profile = analyzeDigitProfile(symbol, history.map((tick) => tick.quote), decimals);
    profilesRef.current.set(symbol, profile);
    setProfiles((previous) => previous.map((feed) =>
      feed.symbol === symbol
        ? { symbol, profile, spot: history.length > 0 ? history[history.length - 1].quote : null, error: feed.error }
        : feed,
    ));
  }, [decimalsFor]);

  const finalizeRound = useCallback((round: ActiveRound) => {
    if (finalizingRoundsRef.current.has(round.id) || activeContractIdsRef.current.size > 0) return;
    finalizingRoundsRef.current.add(round.id);
    const totalOutlay = roundMoney(round.legs.reduce((sum, leg) => sum + leg.buyPrice, 0));
    const totalCollected = roundMoney(round.legs.reduce((sum, leg) => sum + leg.collected, 0));
    const netRoundPnl = roundMoney(totalCollected - totalOutlay);
    const roundJackpots = round.legs.filter((leg) => leg.role === "match" && leg.collected > leg.buyPrice + 0.01).length;
    const nextPnl = roundMoney(pnlRef.current + netRoundPnl);
    const row: AuditRow = {
      timestamp: new Date().toISOString(),
      mode: (round.selectionMode === "longest-drought" ? "Longest Drought" : "Hot Cluster") + " / " + round.plan.matchCount + " Match",
      symbol: round.symbol,
      activeLegs: round.legs.map((leg) => leg.label + " ($" + leg.buyPrice.toFixed(2) + ")").join(" + "),
      settledDigit: round.settledDigit,
      jackpotHits: roundJackpots,
      totalOutlay,
      netRoundPnl,
    };

    pnlRef.current = nextPnl;
    setSessionPnl(nextPnl);
    jackpotHitsRef.current += roundJackpots;
    setJackpotHits(jackpotHitsRef.current);
    auditRef.current = [row, ...auditRef.current].slice(0, 250);
    setAudit(auditRef.current);

    const nextMartingale = nextMartingaleState(
      martingaleRef.current,
      netRoundPnl,
      settingsRef.current.martingaleEnabled,
      settingsRef.current.maxMartingaleSteps,
    );
    martingaleRef.current = nextMartingale;
    setMartingaleStep(nextMartingale.step);

    const nextCold = settleColdSymbolRound(
      coldLedgerRef.current,
      round.symbol,
      netRoundPnl,
      settingsRef.current.coldSymbolRotation,
    );
    coldLedgerRef.current = nextCold;
    setColdLedger(nextCold);

    const nextTrailing = settingsRef.current.trailingProfitLock
      ? updateTrailingProfitState(trailingRef.current, nextPnl)
      : { peakPnl: Math.max(trailingRef.current.peakPnl, nextPnl), armed: false, triggered: false };
    trailingRef.current = nextTrailing;
    peakPnlRef.current = Math.max(peakPnlRef.current, nextPnl);

    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
    activeRoundRef.current = null;
    setActiveRound(null);
    execRef.current = false;
    cooldownUntilRef.current = Date.now() + 1200;
    const breaker = sessionCircuitBreaker(nextPnl, settingsRef.current.stopLoss, settingsRef.current.takeProfit);
    if (breaker) {
      armedRef.current = false;
      pausedRef.current = true;
      setArmed(false);
      setPaused(true);
      setPhase("Session " + breaker + " reached; AUTO-EXEC paused.");
      setNotice("Session " + breaker + " reached at $" + nextPnl.toFixed(2) + ".");
      return;
    }
    if (settingsRef.current.trailingProfitLock && nextTrailing.triggered) {
      armedRef.current = false;
      pausedRef.current = true;
      setArmed(false);
      setPaused(true);
      setPhase("Trailing profit lock triggered; AUTO-EXEC paused.");
      setNotice("Profit giveback exceeded 40% of the session peak ($" + nextTrailing.peakPnl.toFixed(2) + ").");
      return;
    }
    setPhase(
      (netRoundPnl >= 0 ? "Round won +$" : "Round lost -$") +
        Math.abs(netRoundPnl).toFixed(2) +
        " on " + round.symbol + "; cooldown active.",
    );
    maybeAutoFireRef.current();
  }, []);

  const handleContractUpdate = useCallback((raw: unknown) => {
    const payload = framePayload(raw);
    if (!payload) return;
    const contractId = payoutValue(payload.contract_id);
    const round = activeRoundRef.current;
    if (!round || !Number.isFinite(contractId) || contractId <= 0) return;
    const index = round.legs.findIndex((leg) => leg.contractId === contractId);
    if (index < 0) return;

    const currentLeg = round.legs[index];
    const buyPriceValue = payoutValue(payload.buy_price);
    if (buyPriceValue > 0) currentLeg.buyPrice = buyPriceValue;
    const payout = payoutValue(payload.payout);
    if (payout > 0) currentLeg.payout = payout;
    const status = typeof payload.status === "string" ? payload.status.toLowerCase() : "";
    const sold = payload.is_sold === true || payload.is_sold === 1 || payload.is_sold === "1" || ["won", "lost", "sold"].includes(status);
    if (sold && !currentLeg.isSold) {
      currentLeg.isSold = true;
      const sellPrice = payoutValue(payload.sell_price);
      const profit = payoutValue(payload.profit);
      currentLeg.collected = sellPrice >= 0 && payload.sell_price !== undefined
        ? roundMoney(sellPrice)
        : status === "won"
          ? roundMoney(currentLeg.payout)
          : profit > -currentLeg.buyPrice
            ? roundMoney(Math.max(0, currentLeg.buyPrice + profit))
            : 0;
      const digit = exitDigit(payload, decimalsFor(round.symbol));
      if (digit !== null) round.settledDigit = digit;
      activeContractIdsRef.current.delete(contractId);
      if (currentLeg.watchId) void sessionRef.current?.forget(currentLeg.watchId).catch(() => undefined);
    }
    const nextRound = { ...round, legs: [...round.legs] };
    activeRoundRef.current = nextRound;
    setActiveRound(nextRound);
    if (nextRound.legs.every((leg) => leg.isSold) && activeContractIdsRef.current.size === 0) {
      finalizeRound(nextRound);
    }
  }, [decimalsFor, finalizeRound, sessionRef]);

  useEffect(() => {
    bindContractListener(handleContractUpdate);
    return () => bindContractListener(null);
  }, [bindContractListener, handleContractUpdate]);

  useEffect(() => {
    bindNavigationGuard(() =>
      execRef.current || activeRoundRef.current
        ? "Combinatorial Mesh has quotes or open one-tick legs settling; wait for settlement before navigating."
        : null,
    );
    return () => bindNavigationGuard(null);
  }, [bindNavigationGuard]);

  const executeRound = useCallback(async (symbol: CombinatorialSymbol, origin: "auto" | "manual") => {
    if (!connectedRef.current || execRef.current || pausedRef.current || activeRoundRef.current || Date.now() < cooldownUntilRef.current) {
      if (!connectedRef.current && origin === "manual") onConnect();
      return;
    }
    if (accountKindRef.current === "real" && !realAcknowledgedRef.current) {
      pendingRealActionRef.current = { type: "fire", symbol };
      setConfirmReal(true);
      setNotice("Review the real-account confirmation before firing a mesh.");
      return;
    }
    const session = sessionRef.current;
    if (!session) return;
    const settings = settingsRef.current;
    const profile = profilesRef.current.get(symbol);
    if (!profile || profile.samples < COMBINATORIAL_READY_TICKS) {
      if (origin === "manual") onNotice(symbol + " is warming up (" + (profile?.samples ?? 0) + "/" + COMBINATORIAL_READY_TICKS + " ticks).", "bad");
      return;
    }
    const cooldown = coldCooldownRemaining(coldLedgerRef.current, symbol);
    if (settings.coldSymbolRotation && cooldown > 0) {
      if (origin === "manual") onNotice(symbol + " is benched for " + cooldown + " more settled round(s).", "bad");
      return;
    }

    execRef.current = true;
    const matchStake = matchLegStake(
      settings.baseStake,
      settings.martingaleEnabled,
      settings.martingaleMultiplier,
      martingaleRef.current.step,
    );
    const shieldStake = shieldLegStake(settings.matchCount, matchStake, settings.shieldStake, settings.proportionalShield);
    setFocusSymbol(symbol);
    setPhase("Pricing shield alternatives and " + settings.matchCount + " one-tick Match legs on " + symbol + "…");

    try {
      const anchor = rankMeshDigits(profile, settings.matchSelectionMode)[0];
      const suggested = chooseDefaultShield(profile, settings.matchSelectionMode, settings.matchCount, settings.doubleJackpotLock);
      const shieldOptions = settings.barrierOptimizer ? [...COMBINATORIAL_SHIELDS] : [suggested.shield];
      const compatibleShieldKeys = settings.doubleJackpotLock
        ? shieldOptions.filter((option) => option.coveredDigits.includes(anchor)).map((option) => option.key)
        : shieldOptions.map((option) => option.key);
      const shieldRequests: QuoteRequest[] = shieldOptions.map((option) => ({
        symbol,
        contract: option.contract,
        barrier: option.barrier,
        duration: 1,
        durationUnit: "t",
        stake: shieldStake,
        currency: currencyRef.current,
      }));
      const shieldQuotes = await session.quoteBundle(shieldRequests);
      const shieldQuoteMap = new Map<ShieldKey, Quote>(shieldOptions.map((option, index) => [option.key, shieldQuotes[index]]));
      const chosenShield = settings.barrierOptimizer
        ? selectLowestVigShield(shieldQuoteMap, compatibleShieldKeys)
        : suggested.shield;
      if (!chosenShield) throw new Error("Deriv returned no viable Shield quote.");
      const matchDigits = rankMeshDigits(
        profile,
        settings.matchSelectionMode,
        settings.doubleJackpotLock ? chosenShield.coveredDigits : undefined,
      ).slice(0, settings.matchCount);
      if (matchDigits.length !== settings.matchCount) throw new Error("The selected Shield cannot contain the requested Match count.");
      const plan = buildCombinatorialPlan({
        symbol,
        matchCount: settings.matchCount,
        matchDigits,
        shield: chosenShield,
        matchStake,
        shieldStake,
        doubleJackpotLock: settings.doubleJackpotLock,
      });
      const shieldQuote = shieldQuoteMap.get(chosenShield.key);
      if (!shieldQuote) throw new Error("The selected Shield quote expired before order construction.");
      const matchRequests: QuoteRequest[] = matchDigits.map((digit) => ({
        symbol,
        contract: "DIGITMATCH",
        barrier: String(digit),
        duration: 1,
        durationUnit: "t",
        stake: matchStake,
        currency: currencyRef.current,
      }));
      const matchQuotes = await session.quoteBundle(matchRequests);
      const quotes = [...matchQuotes, shieldQuote];
      const plannedLegs = plan.legs;
      if (quotes.length !== plannedLegs.length) throw new Error("Proposal count did not match the mesh legs.");
      const quotedOutlay = roundMoney(quotes.reduce((sum, quote) => sum + quote.ask, 0));
      if (pnlRef.current - quotedOutlay < -Math.abs(settings.stopLoss)) {
        execRef.current = false;
        armedRef.current = false;
        pausedRef.current = true;
        setArmed(false);
        setPaused(true);
        setPhase("Session Stop-Loss headroom is insufficient for the quoted mesh; no legs were purchased.");
        setNotice("Quoted outlay $" + quotedOutlay.toFixed(2) + " would cross the configured session Stop-Loss.");
        return;
      }
      setExpectedPayout(roundMoney(quotes.reduce((sum, quote) => sum + quote.payout, 0)));

      const outcomes = await Promise.allSettled(quotes.map((quote) => session.buy(quote.id, quote.ask)));
      const opened: LiveLeg[] = [];
      outcomes.forEach((outcome, index) => {
        if (outcome.status !== "fulfilled") return;
        const leg = plannedLegs[index];
        const quote = quotes[index];
        opened.push({ ...leg, contractId: outcome.value, watchId: "", buyPrice: quote.ask, payout: quote.payout, collected: 0, isSold: false });
        activeContractIdsRef.current.add(outcome.value);
      });
      if (opened.length === 0) {
        execRef.current = false;
        setPhase("Deriv rejected the mesh purchase; no contracts opened.");
        if (origin === "manual") onNotice("No mesh leg was accepted by Deriv.", "bad");
        return;
      }

      roundCounterRef.current += 1;
      const round: ActiveRound = {
        id: roundCounterRef.current,
        symbol,
        selectionMode: settings.matchSelectionMode,
        plan,
        legs: opened,
        settledDigit: null,
        startedAt: Date.now(),
      };
      activeRoundRef.current = round;
      setActiveRound(round);
      const atomicPurchase = opened.length === quotes.length;
      setPhase(
        atomicPurchase
          ? "LIVE on " + symbol + " — " + opened.length + " simultaneous one-tick contract(s) settling."
          : "PARTIAL MESH PURCHASE on " + symbol + " — requesting exits for accepted legs.",
      );
      if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = window.setTimeout(() => {
        if (activeRoundRef.current?.id !== round.id) return;
        armedRef.current = false;
        setArmed(false);
        setPhase("Settlement response timed out; AUTO-EXEC paused while open contracts remain visible.");
        setNotice("Deriv did not confirm every leg within 30 seconds; FLATTEN ALL remains available.");
      }, 30_000);

      await Promise.all(opened.map(async (leg) => {
        try {
          const watchId = await session.watch(leg.contractId);
          if (activeContractIdsRef.current.has(leg.contractId)) {
            leg.watchId = watchId;
          } else if (watchId) {
            void session.forget(watchId).catch(() => undefined);
          }
        } catch {
          // Settlement callback can precede watch acknowledgement for very fast one-tick contracts.
        }
      }));
      if (!atomicPurchase) {
        await Promise.allSettled(
          opened.filter((leg) => !leg.isSold).map((leg) => session.sell(leg.contractId, 0)),
        );
      }
      if (activeRoundRef.current?.id !== round.id) return;
      const updatedRound = { ...round, legs: [...round.legs] };
      activeRoundRef.current = updatedRound;
      setActiveRound(updatedRound);
      if (activeContractIdsRef.current.size === 0 && updatedRound.legs.every((leg) => leg.isSold)) {
        finalizeRound(updatedRound);
      }
    } catch (error) {
      execRef.current = false;
      setPhase("Mesh execution failed: " + (error instanceof Error ? error.message : String(error)));
      if (origin === "manual") onNotice("Combinatorial mesh failed: " + (error instanceof Error ? error.message : String(error)), "bad");
    }
  }, [finalizeRound, onConnect, onNotice, sessionRef]);

  const getScoreMap = useCallback((): Map<string, number> => {
    const map = new Map<string, number>();
    const mode = settingsRef.current.matchSelectionMode;
    for (const symbol of COMBINATORIAL_SYMBOLS) {
      const profile = profilesRef.current.get(symbol);
      if (!profile || profile.samples < COMBINATORIAL_READY_TICKS) continue;
      const readiness = Math.max(...profile.ticksSinceLastSeen);
      if (readiness < COMBINATORIAL_SIGNAL_DROUGHT) continue;
      const score = mode === "longest-drought"
        ? Math.max(...profile.ticksSinceLastSeen) * 2 + (10 - profile.frequencies[rankMeshDigits(profile, mode)[0] ?? 0])
        : rankMeshDigits(profile, "hot").slice(0, 3).reduce((sum, digit) => sum + profile.frequencies[digit], 0);
      map.set(symbol, score);
    }
    return map;
  }, []);

  const pickAutoSymbol = useCallback((): CombinatorialSymbol | null => {
    const choice = symbolChoice;
    if (choice !== "AUTO") {
      const profile = profilesRef.current.get(choice);
      if (!profile || profile.samples < COMBINATORIAL_READY_TICKS || Math.max(...profile.ticksSinceLastSeen) < COMBINATORIAL_SIGNAL_DROUGHT) return null;
      if (settingsRef.current.coldSymbolRotation && coldCooldownRemaining(coldLedgerRef.current, choice) > 0) return null;
      return choice;
    }
    const available = chooseEligibleSymbol(
      COMBINATORIAL_SYMBOLS,
      coldLedgerRef.current,
      settingsRef.current.coldSymbolRotation,
      getScoreMap(),
    );
    return available as CombinatorialSymbol | null;
  }, [getScoreMap, symbolChoice]);

  const maybeAutoFire = useCallback(() => {
    if (!aliveRef.current || !connectedRef.current || !armedRef.current || pausedRef.current || execRef.current || activeRoundRef.current) return;
    if (Date.now() < cooldownUntilRef.current) return;
    const candidate = pickAutoSymbol();
    if (!candidate) {
      setPhase("AUTO-EXEC ARMED — waiting for a ready symbol and a qualifying digit window.");
      return;
    }
    void executeRound(candidate, "auto");
  }, [executeRound, pickAutoSymbol]);
  maybeAutoFireRef.current = maybeAutoFire;

  useEffect(() => {
    const session = sessionRef.current;
    if (!connected || !session) {
      armedRef.current = false;
      setArmed(false);
      return;
    }
    const generation = ++feedGenerationRef.current;
    const previousHandler = session.onTickAny;
    const onAnyTick = (symbolName: string, tick: Tick) => {
      previousHandler?.(symbolName, tick);
      if (!aliveRef.current || !(COMBINATORIAL_SYMBOLS as readonly string[]).includes(symbolName)) return;
      if (!Number.isFinite(tick.quote) || tick.quote <= 0) return;
      const symbol = symbolName as CombinatorialSymbol;
      const previous = historiesRef.current.get(symbol) ?? [];
      historiesRef.current.set(symbol, mergeTickHistory(previous, [tick]));
      publishProfile(symbol);
      maybeAutoFireRef.current();
    };
    session.onTickAny = onAnyTick;

    const startFeed = async (symbol: CombinatorialSymbol) => {
      try {
        const history = await session.history(symbol, 100, "ticks");
        if (!aliveRef.current || generation !== feedGenerationRef.current) return;
        historiesRef.current.set(symbol, mergeTickHistory(history, historiesRef.current.get(symbol) ?? []));
        publishProfile(symbol);
      } catch (error) {
        if (aliveRef.current && generation === feedGenerationRef.current) {
          setProfiles((previous) => previous.map((feed) => feed.symbol === symbol
            ? { ...feed, error: error instanceof Error ? error.message : String(error) }
            : feed));
        }
      }
      if (!aliveRef.current || generation !== feedGenerationRef.current) return;
      try {
        const subscription = await session.subscribeTicksFor(symbol);
        if (!aliveRef.current || generation !== feedGenerationRef.current) {
          if (subscription) void session.forget(subscription).catch(() => undefined);
          return;
        }
        if (subscription) subscriptionsRef.current.set(symbol, subscription);
      } catch (error) {
        if (aliveRef.current && generation === feedGenerationRef.current) {
          setProfiles((previous) => previous.map((feed) => feed.symbol === symbol
            ? { ...feed, error: error instanceof Error ? error.message : String(error) }
            : feed));
        }
      }
    };
    void Promise.all(COMBINATORIAL_SYMBOLS.map((symbol) => startFeed(symbol)));

    return () => {
      feedGenerationRef.current += 1;
      if (session.onTickAny === onAnyTick) session.onTickAny = previousHandler ?? null;
      for (const subscription of subscriptionsRef.current.values()) {
        if (subscription) void session.forget(subscription).catch(() => undefined);
      }
      subscriptionsRef.current.clear();
    };
  }, [connected, publishProfile, sessionRef]);

  useEffect(() => {
    aliveRef.current = true;
    document.title = "Combinatorial Mesh Hedge | Deriv Quant Platform";
    return () => {
      aliveRef.current = false;
      armedRef.current = false;
      if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current);
      for (const leg of activeRoundRef.current?.legs ?? []) {
        if (leg.watchId) void sessionRef.current?.forget(leg.watchId).catch(() => undefined);
      }
      document.title = "Deriv Quant Platform";
    };
  }, [sessionRef]);

  useEffect(() => {
    if (accountIdRef.current !== accountId) {
      accountIdRef.current = accountId;
      armedRef.current = false;
      setArmed(false);
      realAcknowledgedRef.current = false;
      setRealAcknowledged(false);
    }
  }, [accountId]);

  const handleArm = useCallback(() => {
    if (!connectedRef.current) {
      onConnect();
      return;
    }
    if (pausedRef.current) {
      onNotice("Reset the session after a Stop-Loss or Take-Profit before arming again.", "bad");
      return;
    }
    if (accountKindRef.current === "real" && !realAcknowledgedRef.current) {
      pendingRealActionRef.current = { type: "arm" };
      setConfirmReal(true);
      return;
    }
    armedRef.current = !armedRef.current;
    setArmed(armedRef.current);
    setPhase(armedRef.current ? "AUTO-EXEC ARMED — scanning the five 1-second feeds." : "AUTO-EXEC PAUSED.");
    if (armedRef.current) maybeAutoFireRef.current();
  }, [onConnect, onNotice]);

  const handleManualFire = useCallback((symbol?: CombinatorialSymbol) => {
    if (!connectedRef.current) {
      onConnect();
      return;
    }
    const selected = symbol ?? (symbolChoice === "AUTO" ? focusSymbol : symbolChoice);
    if (accountKindRef.current === "real" && !realAcknowledgedRef.current) {
      setFocusSymbol(selected);
      pendingRealActionRef.current = { type: "fire", symbol: selected };
      setConfirmReal(true);
      return;
    }
    void executeRound(selected, "manual");
  }, [executeRound, focusSymbol, onConnect, symbolChoice]);

  const handleFlattenAll = useCallback(() => {
    armedRef.current = false;
    setArmed(false);
    const round = activeRoundRef.current;
    const session = sessionRef.current;
    if (!round || !session) {
      setPhase("FLATTEN ALL: auto-execution disarmed; no open contracts.");
      return;
    }
    const open = round.legs.filter((leg) => !leg.isSold);
    void Promise.allSettled(open.map((leg) => session.sell(leg.contractId, 0)));
    setPhase("FLATTEN ALL: disarmed and requested market exits for " + open.length + " open leg(s).");
  }, [sessionRef]);

  const handleResetSession = useCallback(() => {
    if (activeRoundRef.current || activeContractIdsRef.current.size > 0 || execRef.current) return;
    armedRef.current = false;
    pausedRef.current = false;
    setArmed(false);
    setPaused(false);
    pnlRef.current = 0;
    peakPnlRef.current = 0;
    martingaleRef.current = { step: 0 };
    coldLedgerRef.current = new Map();
    trailingRef.current = { peakPnl: 0, armed: false, triggered: false };
    jackpotHitsRef.current = 0;
    auditRef.current = [];
    setSessionPnl(0);
    setMartingaleStep(0);
    setColdLedger(coldLedgerRef.current);
    setJackpotHits(0);
    setAudit([]);
    setPhase("Session and strategy telemetry reset.");
  }, []);

  const handleExport = useCallback(() => {
    if (auditRef.current.length === 0) return;
    const csv = buildCombinatorialAuditCsv(auditRef.current);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "combinatorial-mesh-audit-" + new Date().toISOString().slice(0, 10) + ".csv";
    anchor.click();
    URL.revokeObjectURL(url);
  }, []);

  const focusFeed = profiles.find((feed) => feed.symbol === (activeRound?.symbol ?? focusSymbol)) ?? profiles[0];
  const previewMatchStake = matchLegStake(baseStake, martingaleEnabled, martingaleMultiplier, martingaleStep);
  const previewShieldStake = shieldLegStake(matchCount, previewMatchStake, shieldBaseStake, proportionalShield);
  const previewSelection = focusFeed
    ? chooseDefaultShield(focusFeed.profile, longestDrought ? "longest-drought" : "hot", matchCount, doubleJackpotLock)
    : null;
  const previewDigits = previewSelection?.matchDigits ?? [];
  const previewPlan = previewSelection && focusFeed
    ? buildCombinatorialPlan({
        symbol: focusFeed.symbol,
        matchCount,
        matchDigits: previewDigits,
        shield: previewSelection.shield,
        matchStake: previewMatchStake,
        shieldStake: previewShieldStake,
        doubleJackpotLock,
      })
    : null;
  const selectedShield = activeRound?.plan.shield ?? previewPlan?.shield ?? null;
  const selectedBarrierLabel = selectedShield
    ? (selectedShield.contract === "DIGITOVER" ? "OVER " : "UNDER ") + selectedShield.barrier
    : "—";
  const readyCount = profiles.filter((feed) => feed.profile.samples >= COMBINATORIAL_READY_TICKS).length;
  const grossProfit = roundMoney(audit.reduce((sum, row) => sum + Math.max(0, row.netRoundPnl), 0));
  const grossLoss = roundMoney(audit.reduce((sum, row) => sum + Math.abs(Math.min(0, row.netRoundPnl)), 0));
  const profitFactor = grossLoss > 0 ? (grossProfit / grossLoss).toFixed(2) : grossProfit > 0 ? "∞" : "—";
  const bestSymbol = coldSymbolRotation
    ? chooseEligibleSymbol(COMBINATORIAL_SYMBOLS, coldLedger, true, getScoreMap())
    : chooseEligibleSymbol(COMBINATORIAL_SYMBOLS, coldLedger, false, getScoreMap());

  return (
    <main className="min-h-[calc(100vh-3.5rem)] overflow-x-hidden bg-slate-950 px-3 py-3 text-slate-100 sm:px-5">
      <div className="mx-auto max-w-7xl space-y-3">
        <header className="rounded-xl border border-emerald-500/25 bg-gradient-to-r from-slate-900 via-slate-900 to-emerald-950/40 p-3 sm:p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap gap-1.5 text-[9px] font-bold uppercase tracking-wider">
                <span className="rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-emerald-300">Page 13 · Combinatorial Mesh Hedge</span>
                <span className="rounded border border-amber-400/40 bg-amber-400/10 px-2 py-1 text-amber-200">3–5 Same-Tick Matches</span>
              </div>
              <h2 className="mt-2 text-lg font-extrabold tracking-tight sm:text-2xl">COMBINATORIAL DIGIT MESH</h2>
              <p className="mt-1 max-w-3xl text-[11px] leading-relaxed text-slate-300">
                One-tick DIGITMATCH combinations with an OVER/UNDER shield across five independent 1-second synthetic feeds.
                Match coverage is 30%, 40%, or 50%; every selected leg is priced before concurrent dispatch.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Trading account"
                value={accountId}
                disabled={!connected || accounts.length <= 1 || armed || activeRound !== null || execRef.current}
                onChange={(event) => onAccountChange(event.target.value)}
                className="max-w-[155px] rounded-lg border border-slate-700 bg-slate-950 px-2 py-2 text-[10px]"
              >
                {accounts.map((account) => <option key={account.id} value={account.id}>{account.id} · {account.kind}</option>)}
              </select>
              <span className="font-mono text-xs">{balance === null ? "—" : balance.toFixed(2)} {currency}</span>
              {!connected ? <button type="button" onClick={onConnect} className="rounded-lg bg-emerald-400 px-3 py-2 text-xs font-bold text-slate-950">Connect</button> : null}
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-700/70 pt-3">
            <button
              type="button"
              onClick={handleArm}
              className={"rounded-lg px-3 py-2 text-xs font-extrabold " + (armed ? "bg-emerald-300 text-slate-950" : "border border-emerald-400/45 bg-emerald-400/10 text-emerald-200")}
            >
              {armed ? "AUTO-EXEC: ARMED" : "AUTO-EXEC: PAUSED"}
            </button>
            <button
              type="button"
              disabled={!connected || activeRound !== null || execRef.current}
              onClick={() => handleManualFire()}
              className="rounded-lg border border-amber-400/45 bg-amber-400/10 px-3 py-2 text-xs font-bold text-amber-200 disabled:opacity-40"
            >
              FIRE 1× MESH
            </button>
            <button type="button" onClick={handleFlattenAll} className="rounded-lg bg-rose-600 px-3 py-2 text-xs font-bold text-white">FLATTEN ALL</button>
            <button type="button" onClick={() => setSettingsOpen((open) => !open)} className="rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-200">
              {settingsOpen ? "Hide Strategy Controls" : "Show Strategy Controls"}
            </button>
            <label className="ml-auto flex items-center gap-2 text-[10px] text-slate-300">
              Focus feed
              <select value={symbolChoice} onChange={(event) => setSymbolChoice(event.target.value as SymbolChoice)} className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-[10px]">
                <option value="AUTO">AUTO</option>
                {COMBINATORIAL_SYMBOLS.map((symbol) => <option key={symbol} value={symbol}>{symbol}</option>)}
              </select>
            </label>
          </div>
          <div role="status" className="mt-2 min-h-5 text-[11px] text-slate-200">{phase}</div>
          {notice ? <p role="alert" className="mt-1 text-[10px] text-amber-200">{notice}</p> : null}
        </header>

        {settingsOpen ? (
          <section className="rounded-xl border border-slate-800 bg-slate-900/80 p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">Strategy Toggles · Independent Modes</h3>
              <span className="text-[9px] text-slate-500">5 feeds · {readyCount}/5 warmed</span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              <Toggle label="Martingale Recovery" hint="OFF fixes each Match stake; ON escalates after losses, capped by steps and stop-loss." checked={martingaleEnabled} onChange={setMartingaleEnabled} />
              <Toggle label="Longest Drought · Contrarian" hint="OFF selects the hottest digits; ON selects the longest unseen digits." checked={longestDrought} onChange={setLongestDrought} />
              <Toggle label="Double-Jackpot Overlap Lock" hint="Every selected Match digit sits inside the Shield's winning range." checked={doubleJackpotLock} onChange={setDoubleJackpotLock} />
              <Toggle label="Proportional Shield Cushion" hint="Shield stake = max($0.35, Match count × Match stake × 1.35)." checked={proportionalShield} onChange={setProportionalShield} />
              <Toggle label="Sloped-Vig Barrier Optimizer" hint="Compares live 70% and 80% Shield quotes and selects the lowest estimated vig." checked={barrierOptimizer} onChange={setBarrierOptimizer} />
              <Toggle label="Cold-Symbol Auto-Rotation" hint="After four consecutive net losses, benches that feed for six completed rounds." checked={coldSymbolRotation} onChange={setColdSymbolRotation} />
              <Toggle label="Jackpot Trailing Profit-Lock" hint="After +$2.50 session profit, pauses AUTO after a 40% giveback from peak." checked={trailingProfitLock} onChange={setTrailingProfitLock} />
            </div>

            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
              <label className="rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-2 text-[9px] text-slate-400">
                Match predictions
                <select value={matchCount} onChange={(event) => setMatchCount(Number(event.target.value) as MatchCount)} className="mt-1 w-full bg-transparent font-mono text-sm text-slate-100">
                  {[3, 4, 5].map((count) => <option key={count} value={count}>{count} digits · {count * 10}%</option>)}
                </select>
              </label>
              <label className="rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-2 text-[9px] text-slate-400">
                Base leg stake ($)
                <input type="number" min={COMBINATORIAL_MIN_STAKE} step="0.01" value={baseStake} onChange={(event) => setBaseStake(Math.max(COMBINATORIAL_MIN_STAKE, Number(event.target.value) || COMBINATORIAL_MIN_STAKE))} className="mt-1 w-full bg-transparent font-mono text-sm text-slate-100" />
              </label>
              <label className="rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-2 text-[9px] text-slate-400">
                Shield base ($)
                <input type="number" min={COMBINATORIAL_MIN_STAKE} step="0.01" value={shieldBaseStake} onChange={(event) => setShieldBaseStake(Math.max(COMBINATORIAL_MIN_STAKE, Number(event.target.value) || COMBINATORIAL_MIN_STAKE))} className="mt-1 w-full bg-transparent font-mono text-sm text-slate-100" />
              </label>
              <label className="rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-2 text-[9px] text-slate-400">
                Recovery multiplier
                <select value={martingaleMultiplier} onChange={(event) => setMartingaleMultiplier(Number(event.target.value) as 1.5 | 2)} className="mt-1 w-full bg-transparent font-mono text-sm text-slate-100">
                  <option value={1.5}>1.5×</option><option value={2}>2.0×</option>
                </select>
              </label>
              <label className="rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-2 text-[9px] text-slate-400">
                Max martingale steps
                <input type="number" min={1} max={8} step={1} value={maxMartingaleSteps} onChange={(event) => setMaxMartingaleSteps(Math.min(8, Math.max(1, Math.trunc(Number(event.target.value) || 1))))} className="mt-1 w-full bg-transparent font-mono text-sm text-slate-100" />
              </label>
              <label className="rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-2 text-[9px] text-slate-400">
                Session stop-loss ($)
                <input type="number" min={0.35} step="0.05" value={stopLoss} onChange={(event) => setStopLoss(Math.max(0.35, Number(event.target.value) || 0.35))} className="mt-1 w-full bg-transparent font-mono text-sm text-slate-100" />
              </label>
              <label className="rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-2 text-[9px] text-slate-400">
                Session take-profit ($)
                <input type="number" min={0.35} step="0.05" value={takeProfit} onChange={(event) => setTakeProfit(Math.max(0.35, Number(event.target.value) || 0.35))} className="mt-1 w-full bg-transparent font-mono text-sm text-slate-100" />
              </label>
              <button type="button" disabled={activeRound !== null || execRef.current} onClick={handleResetSession} className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-[10px] font-semibold text-slate-200 disabled:opacity-40">Reset Session</button>
            </div>
          </section>
        ) : null}

        <section className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
          <Metric label="Net Session P&L" value={(sessionPnl >= 0 ? "+$" : "-$") + Math.abs(sessionPnl).toFixed(2)} tone={sessionPnl >= 0 ? "green" : "rose"} />
          <Metric label="Profit Factor" value={profitFactor} />
          <Metric label="Jackpot Hits" value={String(jackpotHits)} tone="amber" />
          <Metric label="Settled Rounds" value={String(audit.length)} />
          <Metric label="Martingale Step" value={martingaleEnabled ? martingaleStep + "/" + maxMartingaleSteps : "OFF"} />
          <Metric label="Trailing Peak" value={"$" + peakPnlRef.current.toFixed(2)} />
          <Metric label="Active Feed" value={bestSymbol ?? "warming"} />
          <Metric label="Account" value={accountKind.toUpperCase()} />
        </section>

        <section className="grid min-w-0 gap-3 lg:grid-cols-[minmax(0,1.4fr)_minmax(300px,.8fr)]">
          <article className="min-w-0 rounded-xl border border-slate-800 bg-slate-900/80 p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">60fps Radial Digit Mesh · Drought Rings</h3>
              <span className="font-mono text-[10px] text-emerald-300">{selectedBarrierLabel} · {doubleJackpotLock ? "OVERLAP LOCK" : "OPEN COVERAGE"}</span>
            </div>
            <CombinatorialMeshCanvas
              profile={focusFeed?.profile ?? null}
              matchDigits={activeRound?.plan.matchDigits ?? previewDigits}
              shield={activeRound?.plan.shield ?? previewPlan?.shield ?? null}
              expectedPayout={activeRound
                ? roundMoney(activeRound.legs.reduce((sum, leg) => sum + leg.payout, 0))
                : expectedPayout}
              totalOutlay={activeRound
                ? roundMoney(activeRound.legs.reduce((sum, leg) => sum + leg.buyPrice, 0))
                : previewPlan?.totalOutlay ?? 0}
              liveRound={activeRound !== null}
            />
            <div className="mt-2 grid grid-cols-3 gap-2 text-[10px]">
              <Metric label="Selected Digits" value={(activeRound?.plan.matchDigits ?? previewDigits).join(" · ") || "warming"} tone="amber" />
              <Metric label="Shield Coverage" value={(activeRound?.plan.shield.coverage ?? previewPlan?.shield.coverage ?? 0) + "%"} tone="green" />
              <Metric label="Current Digit" value={focusFeed?.profile.latestDigit === null ? "—" : String(focusFeed?.profile.latestDigit ?? "—")} />
            </div>
          </article>

          <article className="min-w-0 rounded-xl border border-slate-800 bg-slate-900/80 p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">Five-Feed Live Digit Scanner</h3>
              <span className="text-[9px] text-slate-400">{readyCount}/5 ready</span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-1">
              {profiles.map((feed) => {
                const remaining = coldCooldownRemaining(coldLedger, feed.symbol);
                const isSelected = (activeRound?.symbol ?? focusSymbol) === feed.symbol;
                return (
                  <button
                    key={feed.symbol}
                    type="button"
                    onClick={() => { setFocusSymbol(feed.symbol); if (symbolChoice !== "AUTO") setSymbolChoice(feed.symbol); }}
                    className={"min-w-0 rounded-lg border p-2 text-left " + (isSelected ? "border-amber-400/50 bg-amber-400/5" : "border-slate-800 bg-slate-950/60")}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[11px] font-bold">{feed.symbol}</span>
                      <span className={"rounded px-1.5 py-0.5 font-mono text-[9px] " + (remaining > 0 ? "bg-rose-500/15 text-rose-300" : feed.profile.samples >= COMBINATORIAL_READY_TICKS ? "bg-emerald-500/15 text-emerald-300" : "bg-slate-800 text-slate-400")}>
                        {remaining > 0 ? "BENCHED " + remaining + "r" : feed.profile.samples + "/100 ticks"}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-2 font-mono text-[9px] text-slate-400">
                      <span>Spot {feed.spot === null ? "—" : feed.spot.toFixed(feed.profile.decimals)}</span>
                      <span>Hot {rankMeshDigits(feed.profile, "hot").slice(0, 3).join("")}</span>
                      <span>Cold {rankMeshDigits(feed.profile, "longest-drought").slice(0, 3).join("")}</span>
                    </div>
                    {feed.error ? <p className="mt-1 truncate text-[9px] text-rose-300">{feed.error}</p> : null}
                    <div className="mt-1 grid grid-cols-10 gap-0.5">
                      {feed.profile.frequencies.map((frequency, digit) => (
                        <span key={digit} title={digit + ": " + frequency + " hits, drought " + feed.profile.ticksSinceLastSeen[digit]} className={"rounded-sm py-0.5 text-center font-mono text-[8px] " + (activeRound?.plan.matchDigits.includes(digit) && activeRound.symbol === feed.symbol ? "bg-amber-300 text-slate-950" : "bg-slate-800 text-slate-300")}>
                          {digit}
                        </span>
                      ))}
                    </div>
                    <span className="sr-only">frequency values {feed.profile.frequencies.join(", ")}; droughts {feed.profile.ticksSinceLastSeen.join(", ")}</span>
                  </button>
                );
              })}
            </div>
          </article>
        </section>

        {activeRound ? (
          <section className="rounded-xl border border-amber-400/35 bg-amber-400/5 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-amber-200">Live same-tick dispatch · {activeRound.symbol} · #{activeRound.id}</h3>
              <span className="font-mono text-[10px]">{activeRound.legs.filter((leg) => !leg.isSold).length} legs open</span>
            </div>
            <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
              {activeRound.legs.map((leg) => (
                <div key={leg.contractId} className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-2 text-[10px]">
                  <span className="truncate">{leg.role === "match" ? "[MATCH] " : "[SHIELD] "}{leg.label} · {leg.isSold ? "SETTLED" : "OPEN"}</span>
                  <span className="shrink-0 font-mono">${leg.buyPrice.toFixed(2)} → ${leg.payout.toFixed(2)}</span>
                </div>
              ))}
            </div>
          </section>
        ) : null}

        <section className="rounded-xl border border-slate-800 bg-slate-900/80 p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">Session Audit & Settlement Ledger</h3>
            <button type="button" disabled={audit.length === 0} onClick={handleExport} className="rounded-lg border border-slate-700 px-2.5 py-1.5 text-[10px] text-slate-200 disabled:opacity-40">Export CSV</button>
          </div>
          {audit.length === 0 ? <p className="text-[10px] text-slate-400">No settled rounds yet. Trades remain paused until AUTO-EXEC is armed or FIRE is selected.</p> : (
            <div className="max-h-64 space-y-1 overflow-y-auto">
              {audit.slice(0, 60).map((row, index) => (
                <div key={row.timestamp + "-" + index} className="grid grid-cols-[auto_1fr_auto] gap-2 rounded border border-slate-800 bg-slate-950/75 px-2 py-1.5 text-[9px]">
                  <span className="font-mono text-slate-500">{row.timestamp.slice(11, 19)}</span>
                  <span className="min-w-0 truncate"><strong className="text-emerald-300">{row.symbol}</strong> · {row.activeLegs}</span>
                  <span className={"font-mono " + (row.netRoundPnl >= 0 ? "text-emerald-300" : "text-rose-300")}>{row.netRoundPnl >= 0 ? "+" : ""}${row.netRoundPnl.toFixed(2)}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {confirmReal ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <section role="dialog" aria-modal="true" aria-label="Confirm real account execution" className="w-full max-w-md rounded-xl border border-rose-500/40 bg-slate-900 p-4 shadow-xl">
            <h3 className="text-sm font-bold text-rose-300">Confirm real-account trading</h3>
            <p className="mt-2 text-xs text-slate-300">Account {accountId} is live. Confirm that you understand every mesh leg purchases a one-tick contract and may lose its stake.</p>
            <label className="mt-3 flex items-start gap-2 text-[11px] text-slate-200">
              <input type="checkbox" checked={realAcknowledged} onChange={(event) => { realAcknowledgedRef.current = event.target.checked; setRealAcknowledged(event.target.checked); }} />
              <span>I understand and want to enable manual or automatic orders on this real account.</span>
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => { pendingRealActionRef.current = null; setConfirmReal(false); }} className="rounded border border-slate-700 px-3 py-1.5 text-xs">Cancel</button>
              <button
                type="button"
                disabled={!realAcknowledged}
                onClick={() => {
                  realAcknowledgedRef.current = true;
                  setConfirmReal(false);
                  const pending = pendingRealActionRef.current;
                  pendingRealActionRef.current = null;
                  if (pending?.type === "arm") {
                    armedRef.current = true;
                    setArmed(true);
                    setPhase("AUTO-EXEC ARMED — scanning the five 1-second feeds.");
                    maybeAutoFireRef.current();
                  } else if (pending?.type === "fire") {
                    void executeRound(pending.symbol, "manual");
                  }
                }}
                className="rounded bg-rose-600 px-3 py-1.5 text-xs font-bold disabled:opacity-40"
              >
                Acknowledge
              </button>
            </div>
          </section>
        </div>
      ) : null}
    </main>
  );
}

function Metric({ label, value, tone = "default" }: { label: string; value: string; tone?: "default" | "green" | "rose" | "amber" }): ReactElement {
  const toneClass = tone === "green" ? "text-emerald-300" : tone === "rose" ? "text-rose-300" : tone === "amber" ? "text-amber-300" : "text-slate-100";
  return (
    <div className="min-w-0 rounded-lg border border-slate-800 bg-slate-950/75 px-2 py-2">
      <div className="truncate text-[9px] text-slate-500">{label}</div>
      <div className={"mt-0.5 truncate font-mono text-xs font-semibold " + toneClass}>{value}</div>
    </div>
  );
}
