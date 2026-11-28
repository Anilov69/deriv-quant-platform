import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import type { Account, DerivSession, SymbolInfo, Tick } from "@/deriv";
import SessionAdvisorModal from "@/components/SessionAdvisorModal";
import type { SessionAdvisorState } from "@/components/SessionAdvisorModal";
import ChronoCorridorVisualizer from "@/components/ChronoCorridorVisualizer";
import {
  CHRONO_DEFAULT_ACCU_TICKS,
  CHRONO_DEFAULT_GROWTH_RATE,
  CHRONO_DEFAULT_VAULT_THRESHOLD,
  CHRONO_MIN_STAKE,
  CHRONO_SYMBOLS,
  accumulatorRequest,
  analyzeMicrostructure,
  atrFrom,
  chooseChronoWeapon,
  chronoAutoStopLoss,
  chronoAutoTakeProfit,
  chronoCsv,
  chronoDecimalsForPip,
  chronoDefaultPipFor,
  efficiencyRatio,
  rollingAsianMean,
  round2,
  sanitizeChronoBarrier,
  staggeredAnchorRequest,
  staggeredTrapRequest,
  virtualProbeRequests,
} from "@/utils/chronoMath";
import type {
  ChronoDirection,
  ChronoLegRequest,
  ChronoOutcome,
  ChronoRoundLog,
  ChronoWeapon,
  ChronoWeaponMode,
} from "@/utils/chronoMath";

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

interface ContractPayload {
  contract_id?: unknown;
  is_sold?: unknown;
  is_valid_to_sell?: unknown;
  bid_price?: unknown;
  buy_price?: unknown;
  sell_price?: unknown;
  profit?: unknown;
  payout?: unknown;
  status?: unknown;
  tick_count?: unknown;
}

interface ChronoLegState {
  contractId: number;
  watchId: string;
  contractType: ChronoLegRequest["contractType"];
  buyPrice: number;
  bidPrice: number;
  payout: number;
  sold: boolean;
  sellSent: boolean;
  pnl: number;
  stake: number;
}

interface ChronoRound {
  id: number;
  symbol: string;
  tier: 1 | 2;
  weapon: ChronoWeapon;
  direction: ChronoDirection;
  entryStrike: number;
  rollingMean: number;
  resetTarget: number | null;
  legs: ChronoLegState[];
  ticksElapsed: number;
  trapEvaluated: boolean;
  startAt: number;
}

interface ChronoCapability {
  symbol: string;
  ready: boolean;
  error: string | null;
  pipSize: number;
  asianUp: boolean;
  asianDown: boolean;
  resetCall: boolean;
  resetPut: boolean;
  resetTickSupported: boolean;
  resetMinTicks: number;
  accumulator: boolean;
  growthRates: number[];
  minAccumulatorStake: number;
}

const ROUND_WATCHDOG_MS = 25_000;
const inputClass =
  "w-full rounded border border-line bg-ink px-2 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-accent disabled:opacity-50";

function Field({ label, children }: { label: string; children: ReactNode }): ReactElement {
  return (
    <label className="text-[10px] text-muted">
      {label}
      <span className="mt-1 block">{children}</span>
    </label>
  );
}

function numberFrom(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function asContract(raw: unknown): ContractPayload {
  if (typeof raw !== "object" || raw === null) return {};
  const rec = raw as Record<string, unknown>;
  if (typeof rec.proposal_open_contract === "object" && rec.proposal_open_contract !== null) {
    return rec.proposal_open_contract as ContractPayload;
  }
  return rec as ContractPayload;
}

function isSold(payload: ContractPayload): boolean {
  const status = typeof payload.status === "string" ? payload.status.toLowerCase() : "";
  return (
    Number(payload.is_sold) === 1 ||
    payload.is_sold === true ||
    String(payload.is_sold) === "1" ||
    status === "won" ||
    status === "lost" ||
    status === "sold"
  );
}

function isBenignSellError(text: string): boolean {
  return /not found among your open positions|already sold|expired|resale.*not offered/i.test(text);
}

function signedMoney(value: number, currency: string): string {
  return (value >= 0 ? "+$" : "-$") + Math.abs(value).toFixed(2) + " " + currency;
}

export default function ChronoVaultPage(props: Props): ReactElement {
  const {
    sessionRef,
    connected,
    symbols,
    accounts,
    accountId,
    balance,
    currency,
    onConnect,
    onAccountChange,
    onNotice,
    bindContractListener,
  } = props;

  // Hoist ALL useRef declarations at the very top of the component
  const aliveRef = useRef(true);
  const connectedRef = useRef(connected);
  const accountIdRef = useRef(accountId);
  const currencyRef = useRef(currency);
  const symbolsListRef = useRef(symbols);
  const selectedRef = useRef("1HZ75V");
  const secondaryRef = useRef("1HZ100V");
  const baseStakeRef = useRef(CHRONO_MIN_STAKE);
  const weaponModeRef = useRef<ChronoWeaponMode>("asymmetric_corridor");
  const vaultEnabledRef = useRef(true);
  const vaultThresholdRef = useRef(CHRONO_DEFAULT_VAULT_THRESHOLD);
  const growthRateRef = useRef(CHRONO_DEFAULT_GROWTH_RATE);
  const accuTicksRef = useRef(CHRONO_DEFAULT_ACCU_TICKS);
  const stopLossRef = useRef(chronoAutoStopLoss());
  const takeProfitRef = useRef(chronoAutoTakeProfit());
  const armedRef = useRef(false);
  const execRef = useRef(false);
  const trapExecRef = useRef(false);
  const coolingRef = useRef(false);
  const finalizingIdsRef = useRef<Set<number>>(new Set());
  const roundRef = useRef<ChronoRound | null>(null);
  const tier1BankedProfitRef = useRef(0);
  const pnlRef = useRef(0);
  const winsCountRef = useRef(0);
  const lossesCountRef = useRef(0);
  const roundSeqRef = useRef(0);
  const reqIdCounterRef = useRef(0);
  const activeChronoIdsRef = useRef<Set<number>>(new Set<number>());
  const watchIdsRef = useRef<Map<number, string>>(new Map<number, string>());
  const sellSentRef = useRef<Set<number>>(new Set<number>());
  const buyPriceRef = useRef<Map<number, number>>(new Map<number, number>());
  const peakBidRef = useRef<Map<number, number>>(new Map<number, number>());
  const ticksRef = useRef<Tick[]>([]);
  const ticksBySymbolRef = useRef<Record<string, Tick[]>>({});
  const tickCacheRef = useRef<Record<string, number[]>>({});
  const capabilityCacheRef = useRef<Record<string, ChronoCapability>>({});
  const onMarketTickRef = useRef<
    (quotes: readonly number[], symbol: string, localAtr15: number, localAtr100: number) => Promise<void>
  >(async () => undefined);
  const radarSubsRef = useRef<Map<string, string>>(new Map<string, string>());
  const cooldownTimerRef = useRef<number | undefined>(undefined);
  const watchdogTimerRef = useRef<number | undefined>(undefined);
  const setPendingAccuRef = useRef(false);
  const pendingAccuSymbolRef = useRef<string | null>(null);
  const lastTradedSymbolRef = useRef<string>("");

  const [selectedSymbol, setSelectedSymbol] = useState<string>("1HZ75V");
  const [secondarySymbol, setSecondarySymbol] = useState<string>("1HZ100V");
  const [feedTelemetry, setFeedTelemetry] = useState<
    Record<string, { spot: number; atr15: number; atr100: number; impulseMove: number; efficiency: number }>
  >({});
  const [weaponMode, setWeaponMode] = useState<ChronoWeaponMode>("asymmetric_corridor");
  const [baseLegStake] = useState(CHRONO_MIN_STAKE);
  const [vaultEnabled] = useState(true);
  const [vaultUnlockThreshold] = useState(CHRONO_DEFAULT_VAULT_THRESHOLD);
  const [growthRate] = useState(CHRONO_DEFAULT_GROWTH_RATE);
  const [targetAccuTicks] = useState(CHRONO_DEFAULT_ACCU_TICKS);
  const [stopLoss, setStopLoss] = useState(chronoAutoStopLoss());
  const [takeProfit, setTakeProfit] = useState(chronoAutoTakeProfit());
  const [isSlManual, setIsSlManual] = useState(false);
  const [isTpManual, setIsTpManual] = useState(false);
  const [armed, setArmed] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [cooling, setCooling] = useState(false);
  const [phase, setPhase] = useState("Warming the Chrono-Vault market console.");
  const [round, setRound] = useState<ChronoRound | null>(null);
  const [logs, setLogs] = useState<ChronoRoundLog[]>([]);
  const [tier1BankedProfit, setTier1BankedProfit] = useState(0);
  const [pnl, setPnl] = useState(0);
  const [advisor, setAdvisor] = useState<SessionAdvisorState | null>(null);
  const [, setCapabilities] = useState<Record<string, ChronoCapability>>({});
  const [ticks, setTicks] = useState<Tick[]>([]);
  const [spot, setSpot] = useState(0);
  const [atr15, setAtr15] = useState(0);
  const [atr100, setAtr100] = useState(0);
  const [entryStrike, setEntryStrike] = useState(0);
  const [resetTarget, setResetTarget] = useState<number | null>(null);

  // Synchronously mirror all state to refs on every render
  connectedRef.current = connected;
  accountIdRef.current = accountId;
  currencyRef.current = currency;
  symbolsListRef.current = symbols;
  selectedRef.current = selectedSymbol;
  secondaryRef.current = secondarySymbol;
  baseStakeRef.current = baseLegStake;
  weaponModeRef.current = weaponMode;
  vaultEnabledRef.current = vaultEnabled;
  vaultThresholdRef.current = vaultUnlockThreshold;
  growthRateRef.current = growthRate;
  accuTicksRef.current = targetAccuTicks;
  stopLossRef.current = stopLoss;
  takeProfitRef.current = takeProfit;

  const forgetRoundWatches = useCallback(() => {
    const session = sessionRef.current;
    if (session) {
      for (const watchId of watchIdsRef.current.values()) {
        if (watchId) void session.forget(watchId).catch(() => undefined);
      }
    }
    watchIdsRef.current.clear();
  }, [sessionRef]);

  const clearWatchdog = useCallback(() => {
    if (watchdogTimerRef.current !== undefined) {
      window.clearTimeout(watchdogTimerRef.current);
      watchdogTimerRef.current = undefined;
    }
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      if (cooldownTimerRef.current !== undefined) window.clearTimeout(cooldownTimerRef.current);
      clearWatchdog();
      forgetRoundWatches();
      const session = sessionRef.current;
      for (const id of radarSubsRef.current.values()) if (id) void session?.forget(id).catch(() => undefined);
    };
  }, [clearWatchdog, forgetRoundWatches, sessionRef]);

  useEffect(() => {
    if (!isSlManual) {
      const next = chronoAutoStopLoss();
      stopLossRef.current = next;
      setStopLoss(next);
    }
    if (!isTpManual) {
      const next = chronoAutoTakeProfit();
      takeProfitRef.current = next;
      setTakeProfit(next);
    }
  }, [isSlManual, isTpManual]);

  const pipSizeForSymbol = useCallback((symbol: string): number => {
    const cap = capabilityCacheRef.current[symbol];
    if (cap && cap.pipSize > 0) return cap.pipSize;
    const fromSymbols = symbolsListRef.current.find((s) => s.symbol === symbol);
    if (fromSymbols && fromSymbols.pip > 0) return fromSymbols.pip;
    return chronoDefaultPipFor(symbol);
  }, []);

  const stopEngine = useCallback((label: string) => {
    armedRef.current = false;
    setArmed(false);
    setPhase(label);
  }, []);

  const showAdvisor = useCallback(
    (mode: "TP_HIT" | "SL_ZERO_WINS" | "SL_PARTIAL_WINS") => {
      stopEngine(mode === "TP_HIT" ? "Take profit hit - Chrono-Vault stopped" : "Stop loss hit - Chrono-Vault stopped");
      setAdvisor({
        mode,
        pnl: round2(pnlRef.current),
        wins: winsCountRef.current,
        losses: lossesCountRef.current,
        peakLevel: 2,
        stopLoss: Math.abs(stopLossRef.current),
        takeProfit: takeProfitRef.current,
      });
    },
    [stopEngine],
  );

  const sellContract = useCallback(
    (contractId: number) => {
      if (sellSentRef.current.has(contractId)) return;
      sellSentRef.current.add(contractId);
      void sessionRef.current?.sell(contractId, 0).catch((error: unknown) => {
        const msg = error instanceof Error ? error.message : String(error);
        sellSentRef.current.delete(contractId);
        if (!isBenignSellError(msg)) {
          onNotice("Chrono sell was not confirmed: " + msg, "bad");
        }
      });
    },
    [onNotice, sessionRef],
  );

  const finalizeRound = useCallback(
    (outcome: ChronoOutcome) => {
      const current = roundRef.current;
      if (!current) return;
      if (finalizingIdsRef.current.has(current.id)) return;
      finalizingIdsRef.current.add(current.id);

      clearWatchdog();
      forgetRoundWatches();
      activeChronoIdsRef.current.clear();
      sellSentRef.current.clear();
      trapExecRef.current = false;

      const leg1 = current.legs[0];
      const leg2 = current.legs[1];
      const leg1Pnl = leg1?.pnl ?? 0;
      const leg2Pnl = leg2?.pnl ?? 0;
      const net = round2(current.legs.reduce((sum, l) => sum + l.pnl, 0));
      pnlRef.current = round2(pnlRef.current + net);
      setPnl(pnlRef.current);

      if (net > 0) winsCountRef.current += 1;
      else if (net < 0) lossesCountRef.current += 1;

      if (current.tier === 1 && net >= 0.5) {
        tier1BankedProfitRef.current = round2(tier1BankedProfitRef.current + net * 0.5);
        setTier1BankedProfit(tier1BankedProfitRef.current);
        const cap = capabilityCacheRef.current[current.symbol];
        const minAccu = cap?.minAccumulatorStake ?? 1.0;
        // Only arm Tier-2 ACCU when house profit covers Deriv's actual ACCU minimum stake!
        if (vaultEnabledRef.current && cap?.accumulator && tier1BankedProfitRef.current >= minAccu) {
          setPendingAccuRef.current = true;
          pendingAccuSymbolRef.current = current.symbol;
        }
      }

      setLogs((previous) =>
        [
          {
            id: current.id,
            timestamp: Date.now(),
            symbol: current.symbol,
            tier: current.tier,
            weapon: current.weapon,
            outcome,
            leg1Pnl: round2(leg1Pnl),
            leg2Pnl: round2(leg2Pnl),
            netPnl: net,
          },
          ...previous,
        ].slice(0, 300),
      );

      lastTradedSymbolRef.current = current.symbol;
      roundRef.current = null;
      setRound(null);
      execRef.current = false;
      setExecuting(false);
      coolingRef.current = true;
      setCooling(true);
      setPhase(outcome + " (" + (net >= 0 ? "+$" : "-$") + Math.abs(net).toFixed(2) + ") · 1.8s cooldown");

      if (cooldownTimerRef.current !== undefined) window.clearTimeout(cooldownTimerRef.current);
      cooldownTimerRef.current = window.setTimeout(() => {
        cooldownTimerRef.current = undefined;
        coolingRef.current = false;
        setCooling(false);
        if (!aliveRef.current) return;
        if (pnlRef.current >= takeProfitRef.current) {
          showAdvisor("TP_HIT");
        } else if (pnlRef.current <= -Math.abs(stopLossRef.current)) {
          showAdvisor(winsCountRef.current > 0 ? "SL_PARTIAL_WINS" : "SL_ZERO_WINS");
        } else if (armedRef.current) {
          setPhase("Chrono-Vault armed · scanning path microstructure for next round");
        } else {
          setPhase("Round settled · arm when ready");
        }
      }, 1800);
    },
    [clearWatchdog, forgetRoundWatches, showAdvisor],
  );

  const armWatchdog = useCallback(
    (roundId: number) => {
      clearWatchdog();
      watchdogTimerRef.current = window.setTimeout(() => {
        const cur = roundRef.current;
        if (!cur || cur.id !== roundId) return;
        // Self-heal if Deriv dropped a settlement packet so the engine never freezes!
        forgetRoundWatches();
        activeChronoIdsRef.current.clear();
        trapExecRef.current = false;
        roundRef.current = null;
        setRound(null);
        execRef.current = false;
        setExecuting(false);
        setPhase(
          armedRef.current
            ? "Settlement timeout cleared · resuming microstructure scan"
            : "Settlement timeout cleared · idle",
        );
      }, ROUND_WATCHDOG_MS);
    },
    [clearWatchdog, forgetRoundWatches],
  );

  const handleContract = useCallback(
    (raw: unknown) => {
      const data = asContract(raw);
      const contractId = numberFrom(data.contract_id);
      if (contractId <= 0 || !activeChronoIdsRef.current.has(contractId)) return;
      const current = roundRef.current;
      if (!current) {
        activeChronoIdsRef.current.delete(contractId);
        return;
      }
      const legIndex = current.legs.findIndex((leg) => leg.contractId === contractId);
      if (legIndex < 0) {
        if (isSold(data)) activeChronoIdsRef.current.delete(contractId);
        return;
      }

      const bid = numberFrom(data.bid_price);
      const buyPrice = numberFrom(data.buy_price) || buyPriceRef.current.get(contractId) || current.legs[legIndex].buyPrice;
      buyPriceRef.current.set(contractId, buyPrice);

      if (bid > 0 && !isSold(data)) {
        peakBidRef.current.set(contractId, Math.max(peakBidRef.current.get(contractId) ?? 0, bid));
        const legs = current.legs.map((leg) =>
          leg.contractId === contractId
            ? { ...leg, bidPrice: bid, buyPrice, payout: numberFrom(data.payout) || leg.payout }
            : leg,
        );
        roundRef.current = { ...current, legs };
        setRound(roundRef.current);

        if (current.tier === 2 && current.weapon === "ACCU 5% CANNON") {
          const tickCount = numberFrom(data.tick_count);
          if (tickCount >= accuTicksRef.current && numberFrom(data.is_valid_to_sell) === 1) {
            sellContract(contractId);
          }
        }
        return;
      }

      if (isSold(data)) {
        activeChronoIdsRef.current.delete(contractId);
        const wId = watchIdsRef.current.get(contractId);
        if (wId) {
          watchIdsRef.current.delete(contractId);
          void sessionRef.current?.forget(wId).catch(() => undefined);
        }

        const status = typeof data.status === "string" ? data.status.toLowerCase() : "";
        const rawProfit = data.profit !== undefined && data.profit !== null ? Number(data.profit) : NaN;
        const sellPrice = data.sell_price !== undefined && data.sell_price !== null ? Number(data.sell_price) : NaN;
        const payoutVal = numberFrom(data.payout) || current.legs[legIndex].payout;

        let settledPnl = 0;
        if (Number.isFinite(rawProfit)) {
          settledPnl = round2(rawProfit);
        } else if (Number.isFinite(sellPrice) && sellPrice >= 0) {
          settledPnl = round2(sellPrice - buyPrice);
        } else if (status === "won" && payoutVal > 0) {
          settledPnl = round2(payoutVal - buyPrice);
        } else {
          settledPnl = round2(-buyPrice);
        }

        const legs = current.legs.map((leg) =>
          leg.contractId === contractId ? { ...leg, buyPrice, sold: true, pnl: settledPnl } : leg,
        );
        roundRef.current = { ...current, legs };
        setRound(roundRef.current);

        // Wait until both any in-flight T=2 trap purchase AND all open contract IDs have settled
        if (activeChronoIdsRef.current.size === 0 && !trapExecRef.current) {
          const net = round2(legs.reduce((sum, leg) => sum + leg.pnl, 0));
          const outcome: ChronoOutcome =
            current.tier === 2
              ? net > 0
                ? "ACCU CANNON HIT"
                : "ACCU KNOCKOUT (PROFIT LOCKED)"
              : current.weapon === "STAGGERED ANCHOR" && legs.length === 1
                ? net > 0
                  ? "SOLO ANCHOR WIN"
                  : "SOLO ANCHOR MISS"
                : current.weapon === "STAGGERED ANCHOR" && legs.length >= 2 && net >= 0.5
                  ? "STAGGERED DOUBLE-WIN"
                  : current.weapon === "STAGGERED ANCHOR" && legs.length >= 2 && net > 0
                    ? "TREND-LOCKED GREEN"
                    : current.weapon === "STAGGERED ANCHOR" && legs.length >= 2 && net >= -0.2
                      ? "REVERSAL SCRATCH"
                      : current.weapon === "VIRTUAL PROBE" && net >= 0.5
                        ? "VIRTUAL SNAP DOUBLE-WIN"
                        : current.weapon === "VIRTUAL PROBE" && net >= -0.2
                          ? "CALM DRIFT SCRATCH"
                          : "BREAKOUT MISS";
          finalizeRound(outcome);
        }
      }
    },
    [finalizeRound, sellContract, sessionRef],
  );

  useEffect(() => {
    bindContractListener(handleContract);
    return () => bindContractListener(null);
  }, [bindContractListener, handleContract]);

  const discoverCapabilities = useCallback(
    async (symbol: string): Promise<void> => {
      const session = sessionRef.current;
      if (!session || !connectedRef.current) return;
      const cached = capabilityCacheRef.current[symbol];
      if (cached?.ready) {
        setCapabilities((previous) => ({ ...previous, [symbol]: cached }));
        return;
      }
      try {
        ++reqIdCounterRef.current;
        // Clean contracts_for payload: { contracts_for: symbol } only.
        const offers = await session.contractsFor(symbol);
        if (!aliveRef.current) return;
        const types = new Set(offers.map((offer) => offer.contractType.toUpperCase()));
        let pipSize = chronoDefaultPipFor(symbol);
        let minAccuStake = 1.0;
        for (const offer of offers) {
          if (offer.pipSize > 0) pipSize = offer.pipSize;
          if (offer.contractType.toUpperCase() === "ACCU" && offer.minContractStake && offer.minContractStake > 0) {
            minAccuStake = offer.minContractStake;
          }
        }
        const capability: ChronoCapability = {
          symbol,
          ready: true,
          error: null,
          pipSize,
          asianUp: types.has("NOTOUCH"),
          asianDown: types.has("ONETOUCH"),
          resetCall: types.has("CALL"),
          resetPut: types.has("PUT"),
          resetTickSupported: types.has("CALL") && types.has("PUT"),
          resetMinTicks: 5,
          accumulator: types.has("ACCU"),
          growthRates: [0.01, 0.02, 0.03, 0.04, 0.05],
          minAccumulatorStake: minAccuStake,
        };
        capabilityCacheRef.current[symbol] = capability;
        setCapabilities((previous) => ({ ...previous, [symbol]: capability }));
      } catch (error) {
        setCapabilities((previous) => ({
          ...previous,
          [symbol]: {
            symbol,
            ready: false,
            error: error instanceof Error ? error.message : String(error),
            pipSize: chronoDefaultPipFor(symbol),
            asianUp: false,
            asianDown: false,
            resetCall: false,
            resetPut: false,
            resetTickSupported: false,
            resetMinTicks: 0,
            accumulator: false,
            growthRates: [],
            minAccumulatorStake: 1,
          },
        }));
      }
    },
    [sessionRef],
  );

  const startFeed = useCallback(
    async (symbol: string): Promise<void> => {
      const session = sessionRef.current;
      if (!session || !connectedRef.current || radarSubsRef.current.has(symbol)) return;
      try {
        let seededTicks = ticksBySymbolRef.current[symbol];
        if (!seededTicks || seededTicks.length === 0) {
          ++reqIdCounterRef.current;
          seededTicks = (await session.history(symbol, 100, "ticks")).slice(-120);
        }
        if (!aliveRef.current || ![selectedRef.current, secondaryRef.current].includes(symbol)) return;
        const quotes = seededTicks
          .map((tick) => tick.quote)
          .filter((quote) => Number.isFinite(quote) && quote > 0)
          .slice(-120);
        ticksBySymbolRef.current[symbol] = seededTicks;
        tickCacheRef.current[symbol] = quotes;
        const metric = {
          spot: quotes[quotes.length - 1] ?? 0,
          atr15: atrFrom(quotes.slice(-15)),
          atr100: atrFrom(quotes),
        };
        const signal = analyzeMicrostructure(quotes);
        setFeedTelemetry((previous) => ({
          ...previous,
          [symbol]: { ...metric, impulseMove: signal.momentumMove, efficiency: signal.efficiencyRatio },
        }));
        if (symbol === selectedRef.current) {
          ticksRef.current = seededTicks;
          setTicks(seededTicks);
          setSpot(metric.spot);
          setAtr15(metric.atr15);
          setAtr100(metric.atr100);
          setEntryStrike(metric.spot);
          setResetTarget(null);
        }
        ++reqIdCounterRef.current;
        const subscriptionId = await session.subscribeTicksFor(symbol);
        if (!subscriptionId) return;
        if (![selectedRef.current, secondaryRef.current].includes(symbol)) {
          void session.forget(subscriptionId);
          return;
        }
        radarSubsRef.current.set(symbol, subscriptionId);
      } catch (error) {
        onNotice(
          "Chrono feed failed for " + symbol + ": " + (error instanceof Error ? error.message : String(error)),
          "bad",
        );
      }
    },
    [onNotice, sessionRef],
  );

  const appendChronoLegs = useCallback(
    async (symbol: string, requests: ChronoLegRequest[], appendToExisting = false): Promise<void> => {
      const session = sessionRef.current;
      if (!session) throw new Error("No Deriv session.");
      const acctCurrency = currencyRef.current || "USD";

      if (requests.some((request) => request.contractType === "ACCU")) {
        const request = requests[0];
        if (!request) throw new Error("Missing ACCU request.");
        const cap = capabilityCacheRef.current[symbol];
        const minAccu = cap?.minAccumulatorStake ?? 1.0;
        const accuStake = round2(Math.max(minAccu, Math.min(tier1BankedProfitRef.current, request.stake)));
        const quote = await session.quoteAccumulator({
          symbol,
          stake: accuStake,
          currency: acctCurrency,
          growthRate: request.growthRate ?? 0.05,
          takeProfit: round2(Math.max(0.25, accuStake * 0.45)),
        });
        const contractId = await session.buy(quote.id, quote.ask);
        const leg: ChronoLegState = {
          contractId,
          watchId: "",
          contractType: "ACCU",
          buyPrice: quote.ask,
          bidPrice: quote.ask,
          payout: round2(quote.payout),
          sold: false,
          sellSent: false,
          pnl: 0,
          stake: quote.ask,
        };
        buyPriceRef.current.set(contractId, quote.ask);
        activeChronoIdsRef.current.add(contractId);
        const current = roundRef.current;
        if (current) {
          roundRef.current = { ...current, legs: appendToExisting ? [...current.legs, leg] : [leg] };
          setRound(roundRef.current);
        }
        const watchId = await session.watch(contractId).catch(() => "");
        if (watchId && activeChronoIdsRef.current.has(contractId)) {
          leg.watchId = watchId;
          watchIdsRef.current.set(contractId, watchId);
        } else if (watchId) {
          void session.forget(watchId).catch(() => undefined);
        }
        return;
      }

      const buildPayloads = (reqs: ChronoLegRequest[]) =>
        reqs.map((request) => {
          const payload: Record<string, unknown> = {
            symbol,
            contract: request.contractType,
            stake: request.stake,
            currency: acctCurrency,
            duration: request.duration ?? 5,
            durationUnit: request.durationUnit ?? "t",
          };
          delete payload.barrier2;
          if (request.contractType === "CALL" || request.contractType === "PUT") {
            delete payload.barrier;
          } else if (typeof request.barrier === "string" && request.barrier.trim()) {
            payload.barrier = request.barrier.trim();
          }
          return payload as never;
        });

      let quotes;
      try {
        quotes = await session.quoteBundle(buildPayloads(requests));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // Self-heal Mode B NOTOUCH/ONETOUCH barrier distance errors automatically!
        if (/away from the spot|too close|barrier|offers no return/i.test(msg)) {
          const factor = /offers no return/i.test(msg) ? 0.55 : 1.75;
          const pip = pipSizeForSymbol(symbol);
          const adjusted = requests.map((r) => {
            if (!r.barrier) return r;
            const sign: "+" | "-" = r.barrier.trim().startsWith("-") ? "-" : "+";
            const rawVal = Math.abs(Number.parseFloat(r.barrier.replace(/^[+-]+/, "")));
            return { ...r, barrier: sanitizeChronoBarrier(rawVal * factor, pip, sign) };
          });
          quotes = await session.quoteBundle(buildPayloads(adjusted));
        } else {
          throw err;
        }
      }

      // Register legs in roundRef BEFORE awaiting watch() so instant 5t updates are never missed!
      const legs: ChronoLegState[] = [];
      for (let i = 0; i < quotes.length; i += 1) {
        const quote = quotes[i];
        const request = requests[i];
        const contractId = await session.buy(quote.id, quote.ask);
        buyPriceRef.current.set(contractId, quote.ask);
        activeChronoIdsRef.current.add(contractId);
        legs.push({
          contractId,
          watchId: "",
          contractType: request.contractType,
          buyPrice: quote.ask,
          bidPrice: quote.ask,
          payout: round2(quote.payout),
          sold: false,
          sellSent: false,
          pnl: 0,
          stake: quote.ask,
        });
      }

      const current = roundRef.current;
      if (current) {
        const mergedLegs = appendToExisting ? [...current.legs, ...legs] : legs;
        roundRef.current = { ...current, legs: mergedLegs };
        setRound(roundRef.current);
      }

      await Promise.all(
        legs.map(async (leg) => {
          ++reqIdCounterRef.current;
          const watchId = await session.watch(leg.contractId).catch(() => "");
          if (watchId && activeChronoIdsRef.current.has(leg.contractId)) {
            leg.watchId = watchId;
            watchIdsRef.current.set(leg.contractId, watchId);
          } else if (watchId) {
            void session.forget(watchId).catch(() => undefined);
          }
        }),
      );
    },
    [pipSizeForSymbol, sessionRef],
  );

  const onMarketTick = useCallback(
    async (quotes: readonly number[], symbol: string, localAtr15: number, _localAtr100: number): Promise<void> => {
      if (!connectedRef.current || !aliveRef.current) return;

      // ----------------------------------------------------------------------
      // PHASE A: Manage Open Mode-A Staggered Anchor at Tick T=2 (if active!)
      // ----------------------------------------------------------------------
      const openRound = roundRef.current;
      if (openRound) {
        if (
          openRound.weapon === "STAGGERED ANCHOR" &&
          openRound.symbol === symbol &&
          openRound.legs.length === 1 &&
          !openRound.legs[0].sold &&
          !trapExecRef.current
        ) {
          const nextElapsed = openRound.ticksElapsed + 1;
          openRound.ticksElapsed = nextElapsed;
          if (nextElapsed === 2 && !openRound.trapEvaluated) {
            openRound.trapEvaluated = true;
            const currentSpot = quotes[quotes.length - 1] ?? openRound.entryStrike;
            const signedMove =
              openRound.direction === "bullish"
                ? currentSpot - openRound.entryStrike
                : openRound.entryStrike - currentSpot;

            if (signedMove >= localAtr15 * 1.15 && openRound.direction !== "neutral") {
              trapExecRef.current = true;
              const trapReq = staggeredTrapRequest(openRound.direction, 0.35);
              setResetTarget(currentSpot);
              setPhase("Mode A · T=2 $0.35 peak trap locked on " + symbol);
              try {
                await appendChronoLegs(symbol, [trapReq], true);
              } catch {
                // Solo anchor continues cleanly to settlement if T=2 trap proposal was rejected
              } finally {
                trapExecRef.current = false;
                if (activeChronoIdsRef.current.size === 0 && roundRef.current?.id === openRound.id) {
                  const net = round2(roundRef.current.legs.reduce((s, l) => s + l.pnl, 0));
                  finalizeRound(net > 0 ? "SOLO ANCHOR WIN" : "SOLO ANCHOR MISS");
                }
              }
            } else if (signedMove <= -localAtr15 * 0.85) {
              setPhase("Mode A · T=2 adverse drift — riding bounded 5t anchor");
            } else {
              setPhase("Mode A · T=2 corridor steady — anchor runs solo");
            }
          }
        }
        return;
      }

      // ----------------------------------------------------------------------
      // PHASE B: Scan for New Round Entry (Requires Armed, Not Executing/Cooling)
      // ----------------------------------------------------------------------
      if (!armedRef.current || execRef.current || coolingRef.current || activeChronoIdsRef.current.size > 0) {
        return;
      }

      // 1. Check Tier-2 House-Money ACCU Cannon (if armed & funded)
      if (setPendingAccuRef.current && pendingAccuSymbolRef.current) {
        const accuSym = pendingAccuSymbolRef.current;
        const cap = capabilityCacheRef.current[accuSym];
        const minAccu = cap?.minAccumulatorStake ?? 1.0;
        setPendingAccuRef.current = false;
        pendingAccuSymbolRef.current = null;

        if (vaultEnabledRef.current && cap?.accumulator && tier1BankedProfitRef.current >= minAccu) {
          const request = accumulatorRequest(minAccu, growthRateRef.current, 0.38);
          const id = ++roundSeqRef.current;
          const current: ChronoRound = {
            id,
            symbol: accuSym,
            tier: 2,
            weapon: "ACCU 5% CANNON",
            direction: "neutral",
            entryStrike: quotes[quotes.length - 1] ?? 0,
            rollingMean: rollingAsianMean(quotes),
            resetTarget: null,
            legs: [],
            ticksElapsed: 0,
            trapEvaluated: true,
            startAt: Date.now(),
          };
          roundRef.current = current;
          setRound(current);
          execRef.current = true;
          setExecuting(true);
          setPhase("Tier 2 · house-money ACCU cannon on " + accuSym);
          try {
            await appendChronoLegs(accuSym, [request], false);
            armWatchdog(id);
            return;
          } catch {
            // Gracefully clear and continue straight into Tier-1 scanning without locking up!
            roundRef.current = null;
            setRound(null);
            execRef.current = false;
            setExecuting(false);
          }
        }
      }

      const signal = analyzeMicrostructure(quotes);
      const decision = chooseChronoWeapon(weaponModeRef.current, signal);

      // 2. Mode B: Virtual Probe Snap-Back Corridor (Exact Symbol Pip Precision!)
      if (weaponModeRef.current === "virtual_probe") {
        if (decision.weapon !== "VIRTUAL PROBE" || (decision.direction !== "bullish" && decision.direction !== "bearish")) {
          setPhase(decision.reason);
          return;
        }
        const currentSpot = quotes[quotes.length - 1] ?? 0;
        const refSpot = quotes.length >= 6 ? quotes[quotes.length - 6] : (quotes[0] ?? currentSpot);
        const pip = pipSizeForSymbol(symbol);
        const surgeUp = decision.direction === "bullish";
        const noTouchBarrier = sanitizeChronoBarrier(localAtr15 * 1.45, pip, surgeUp ? "+" : "-");
        const oneTouchBarrier = sanitizeChronoBarrier(localAtr15 * 1.3, pip, surgeUp ? "-" : "+");
        const requests = virtualProbeRequests(decision.direction, noTouchBarrier, oneTouchBarrier, 0.45, 0.35);

        const id = ++roundSeqRef.current;
        const current: ChronoRound = {
          id,
          symbol,
          tier: 1,
          weapon: "VIRTUAL PROBE",
          direction: decision.direction,
          entryStrike: refSpot,
          rollingMean: rollingAsianMean(quotes),
          resetTarget: currentSpot,
          legs: [],
          ticksElapsed: 0,
          trapEvaluated: true,
          startAt: Date.now(),
        };
        roundRef.current = current;
        setRound(current);
        execRef.current = true;
        setExecuting(true);
        setEntryStrike(currentSpot);
        setPhase("Mode B · Virtual Probe corridor live on " + symbol + " (" + noTouchBarrier + " / " + oneTouchBarrier + ")");
        try {
          await appendChronoLegs(symbol, requests, false);
          armWatchdog(id);
        } catch (error) {
          roundRef.current = null;
          setRound(null);
          execRef.current = false;
          setExecuting(false);
          onNotice(
            "Virtual probe skipped on " + symbol + ": " + (error instanceof Error ? error.message : String(error)),
            "bad",
          );
        }
        return;
      }

      // 3. Mode A: Staggered Asymmetric Anchor (Fresh Entry Every Round — Never Locks After 2 Trades!)
      if (!decision.weapon || (decision.direction !== "bullish" && decision.direction !== "bearish")) {
        setPhase(decision.reason);
        return;
      }

      const entry = quotes[quotes.length - 1] ?? 0;
      const request = staggeredAnchorRequest(decision.direction, 0.45);
      const id = ++roundSeqRef.current;
      const current: ChronoRound = {
        id,
        symbol,
        tier: 1,
        weapon: "STAGGERED ANCHOR",
        direction: decision.direction,
        entryStrike: entry,
        rollingMean: rollingAsianMean(quotes),
        resetTarget: null,
        legs: [],
        ticksElapsed: 0,
        trapEvaluated: false,
        startAt: Date.now(),
      };
      roundRef.current = current;
      setRound(current);
      execRef.current = true;
      setExecuting(true);
      setEntryStrike(entry);
      setResetTarget(null);
      setPhase("Mode A · T=0 $0.45 " + decision.direction + " anchor live on " + symbol);
      try {
        await appendChronoLegs(symbol, [request], false);
        armWatchdog(id);
      } catch (error) {
        roundRef.current = null;
        setRound(null);
        execRef.current = false;
        setExecuting(false);
        onNotice(
          "Staggered anchor skipped on " + symbol + ": " + (error instanceof Error ? error.message : String(error)),
          "bad",
        );
      }
    },
    [appendChronoLegs, armWatchdog, finalizeRound, onNotice, pipSizeForSymbol],
  );

  onMarketTickRef.current = onMarketTick;

  useEffect(() => {
    if (!connected) return;
    const session = sessionRef.current;
    if (!session) return;
    let cancelled = false;
    let staggerTimer: number | undefined;
    const activeSymbols = Array.from(
      new Set([selectedSymbol, secondarySymbol].filter((symbol) => symbol && symbol !== "NONE")),
    );

    const handler = (symbol: string, tick: Tick): void => {
      if (!activeSymbols.includes(symbol)) return;
      const quote = Number(tick.quote);
      if (!Number.isFinite(quote) || quote <= 0) return;
      const nextTicks = [...(ticksBySymbolRef.current[symbol] ?? []).slice(-119), { ...tick, quote }];
      ticksBySymbolRef.current[symbol] = nextTicks;
      const quotes = [...(tickCacheRef.current[symbol] ?? []), quote].slice(-120);
      tickCacheRef.current[symbol] = quotes;
      const localAtr15 = atrFrom(quotes.slice(-15));
      const localAtr100 = atrFrom(quotes.slice(-100));
      const signal = analyzeMicrostructure(quotes);
      setFeedTelemetry((previous) => ({
        ...previous,
        [symbol]: {
          spot: quote,
          atr15: localAtr15,
          atr100: localAtr100,
          impulseMove: signal.momentumMove,
          efficiency: signal.efficiencyRatio,
        },
      }));
      if (symbol === selectedRef.current) {
        ticksRef.current = nextTicks;
        setTicks(nextTicks);
        setSpot(quote);
        setAtr15(localAtr15);
        setAtr100(localAtr100);
        if (!entryStrike && quotes.length > 0) setEntryStrike(quote);
      }
      void onMarketTickRef.current(quotes, symbol, localAtr15, localAtr100);
    };
    session.onTickAny = handler;

    const seedMarkets = async (): Promise<void> => {
      const primary = activeSymbols[0];
      if (!primary) return;
      await discoverCapabilities(primary);
      if (cancelled) return;
      await startFeed(primary);
      if (activeSymbols.length < 2) return;
      await new Promise<void>((resolve) => {
        staggerTimer = window.setTimeout(resolve, 350);
      });
      if (cancelled) return;
      const secondary = activeSymbols[1];
      await discoverCapabilities(secondary);
      if (cancelled) return;
      await startFeed(secondary);
    };
    void seedMarkets();
    return () => {
      cancelled = true;
      if (staggerTimer !== undefined) window.clearTimeout(staggerTimer);
      if (session.onTickAny === handler) session.onTickAny = null;
      for (const [symbol, subscriptionId] of Array.from(radarSubsRef.current.entries())) {
        if (!subscriptionId) continue;
        ++reqIdCounterRef.current;
        void session.forget(subscriptionId).catch(() => undefined);
        radarSubsRef.current.delete(symbol);
      }
    };
  }, [accountId, connected, discoverCapabilities, entryStrike, selectedSymbol, secondarySymbol, sessionRef, startFeed]);

  const armEngine = useCallback(() => {
    if (!connectedRef.current) {
      onConnect();
      return;
    }
    armedRef.current = true;
    setArmed(true);
    setPhase("Chrono-Vault armed · scanning path microstructure");
  }, [onConnect]);

  const toggleArmed = useCallback(() => {
    if (armedRef.current) {
      stopEngine("Chrono-Vault paused · active round settles cleanly");
    } else {
      armEngine();
    }
  }, [armEngine, stopEngine]);

  const resetSession = useCallback(() => {
    if (execRef.current || roundRef.current || activeChronoIdsRef.current.size > 0) return;
    stopEngine("Session reset · Chrono-Vault idle");
    pnlRef.current = 0;
    winsCountRef.current = 0;
    lossesCountRef.current = 0;
    tier1BankedProfitRef.current = 0;
    setPendingAccuRef.current = false;
    pendingAccuSymbolRef.current = null;
    setPnl(0);
    setTier1BankedProfit(0);
    setLogs([]);
    setAdvisor(null);
  }, [stopEngine]);

  const bankedLocked = tier1BankedProfit < vaultUnlockThreshold;
  const vaultArmed = vaultEnabled && !bankedLocked;
  const spotDecimals = chronoDecimalsForPip(pipSizeForSymbol(selectedSymbol));

  const geometry = useMemo(
    () => ({
      spot,
      entryStrike,
      rollingAsianMean: rollingAsianMean(ticks.map((tick) => tick.quote)),
      resetTarget,
      corridorLow: Math.min(entryStrike || spot, rollingAsianMean(ticks.map((tick) => tick.quote)) || spot),
      corridorHigh: Math.max(entryStrike || spot, rollingAsianMean(ticks.map((tick) => tick.quote)) || spot),
      bankedProfit: tier1BankedProfit,
      vaultThreshold: vaultUnlockThreshold,
      protectedPrincipal: 13,
    }),
    [entryStrike, resetTarget, spot, tier1BankedProfit, ticks, vaultUnlockThreshold],
  );

  const downloadCsv = useCallback(() => {
    const blob = new Blob([chronoCsv(logs)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "chrono-vault-rounds.csv";
    anchor.click();
    URL.revokeObjectURL(url);
  }, [logs]);

  useEffect(() => {
    document.title = "Chrono-Vault | Deriv Quant Platform";
    return () => {
      document.title = "Deriv Quant Platform";
    };
  }, []);

  return (
    <div className="min-h-full w-full max-w-full overflow-x-hidden p-3 sm:p-4">
      <div className="mx-auto max-w-[1500px] min-w-0 space-y-3">
        <header className="rounded-lg border border-line bg-panel p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <span className="rounded-full border border-violet-400/40 bg-violet-400/10 px-2 py-0.5 text-[9px] font-bold uppercase tracking-widest text-violet-300">
                Page 8 · Standalone
              </span>
              <h1 className="mt-2 text-xl font-semibold tracking-tight text-slate-100 sm:text-2xl">Chrono-Vault</h1>
              <p className="mt-1 max-w-3xl text-xs leading-relaxed text-muted">
                Path-dependent Staggered Corridor &amp; Virtual Probe arbitrage with protected principal and house-money
                accumulator cannon.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={
                  "rounded-full border px-2.5 py-1 text-[10px] font-semibold " +
                  (connected ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-300" : "border-line bg-ink/60 text-muted")
                }
              >
                {connected ? "WebSocket live" : "Disconnected"}
              </span>
              {!connected ? (
                <button
                  type="button"
                  onClick={onConnect}
                  className="rounded border border-accent bg-accent px-3 py-1.5 text-xs font-semibold text-ink"
                >
                  Connect
                </button>
              ) : null}
              <select
                value={accountId}
                onChange={(event) => onAccountChange(event.target.value)}
                disabled={executing || round !== null}
                className="rounded border border-line bg-ink px-2 py-1 font-mono text-[10px] text-slate-200"
              >
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.label} · {account.kind.toUpperCase()}
                  </option>
                ))}
              </select>
              <span className="rounded border border-line bg-ink/60 px-2 py-1 font-mono text-[10px] text-slate-200">
                {balance === null ? "-" : "$" + balance.toFixed(2)} {currency}
              </span>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded border border-line bg-ink/50 px-3 py-2">
            <div>
              <p className="text-[9px] font-bold uppercase tracking-widest text-muted">Engine phase</p>
              <p className="mt-0.5 font-mono text-[11px] text-slate-200">{phase}</p>
            </div>
            <span
              className={
                "rounded-full border px-2 py-0.5 text-[9px] font-bold uppercase tracking-widest " +
                (armed ? "border-emerald-400/50 bg-emerald-400/10 text-emerald-300" : "border-line text-muted")
              }
            >
              {executing ? "ROUND LOCKED" : armed ? "ARMED · CONTINUOUS" : "IDLE"}
            </span>
          </div>
        </header>

        <div className="grid min-w-0 gap-3 xl:grid-cols-[minmax(0,1fr)_370px]">
          <div className="min-w-0 space-y-3">
            <ChronoCorridorVisualizer geometry={geometry} active={Boolean(round)} armed={vaultArmed} />

            <section className="rounded-lg border border-line bg-panel p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold tracking-tight">Chrono microstructure</h2>
                  <p className="text-[10px] text-muted">Five-tick exhaustion, three-tick momentum and rolling Asian mean.</p>
                </div>
                <span className="rounded border border-line px-2 py-1 font-mono text-[10px] text-slate-300">
                  Spot ${spot > 0 ? spot.toFixed(spotDecimals) : "—"}
                </span>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                {[
                  ["ATR 15", atr15.toFixed(Math.max(2, spotDecimals))],
                  ["ATR 100", atr100.toFixed(Math.max(2, spotDecimals))],
                  ["Compression", atr100 > 0 ? (atr15 / atr100).toFixed(3) : "—"],
                  [
                    "Efficiency 3",
                    ticks.length >= 4 ? efficiencyRatio(ticks.slice(-4).map((tick) => tick.quote)).toFixed(3) : "—",
                  ],
                ].map(([label, value]) => (
                  <div key={label} className="rounded border border-line bg-ink/50 px-2 py-1.5">
                    <p className="text-[8px] uppercase tracking-widest text-muted">{label}</p>
                    <p className="mt-0.5 font-mono text-[11px] text-slate-200">{value}</p>
                  </div>
                ))}
              </div>
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                {[
                  selectedSymbol,
                  ...(secondarySymbol !== "NONE" && secondarySymbol !== selectedSymbol ? [secondarySymbol] : []),
                ].map((symbol, index) => {
                  const metric = feedTelemetry[symbol];
                  const minAtrMult = weaponMode === "virtual_probe" ? 1.5 : 1.35;
                  const minEr = weaponMode === "virtual_probe" ? 0.65 : 0.62;
                  const ready = Boolean(
                    metric &&
                      metric.atr100 > 0 &&
                      metric.atr15 >= metric.atr100 * 0.9 &&
                      Math.abs(metric.impulseMove) >= metric.atr15 * minAtrMult &&
                      metric.efficiency >= minEr,
                  );
                  return (
                    <div
                      key={symbol}
                      className="flex items-center justify-between gap-2 rounded border border-line bg-ink/50 px-2 py-1.5"
                    >
                      <div>
                        <p className="text-[8px] uppercase tracking-widest text-muted">
                          {index === 0 ? "Primary" : "Secondary"} · {symbol}
                        </p>
                        <p className="mt-0.5 font-mono text-[9px] text-slate-300">
                          {metric
                            ? "ATR15 " +
                              metric.atr15.toFixed(4) +
                              " / ATR100 " +
                              metric.atr100.toFixed(4) +
                              " · ER3 " +
                              metric.efficiency.toFixed(2)
                            : "Warming feed…"}
                        </p>
                      </div>
                      <span
                        className={
                          "rounded border px-1.5 py-0.5 text-[8px] font-semibold " +
                          (ready
                            ? "border-emerald-400/40 text-emerald-300"
                            : "border-amber-400/40 text-amber-200")
                        }
                      >
                        {ready ? "IMPULSE READY" : "WAITING · 1.35x/1.50x ATR"}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>

          <aside className="min-w-0 space-y-3">
            <section className="rounded-lg border border-line bg-panel p-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold tracking-tight">Chrono control</h2>
                <span className="rounded border border-line px-2 py-0.5 text-[9px] uppercase tracking-widest text-muted">
                  Rounds: {logs.length}
                </span>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <Field label="Primary market">
                  <select
                    value={selectedSymbol}
                    onChange={(event) => setSelectedSymbol(event.target.value)}
                    disabled={executing || round !== null}
                    className={inputClass}
                  >
                    {CHRONO_SYMBOLS.map((symbol) => (
                      <option key={symbol} value={symbol}>
                        {symbol}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Secondary radar">
                  <select
                    value={secondarySymbol}
                    onChange={(event) => setSecondarySymbol(event.target.value)}
                    disabled={executing || round !== null}
                    className={inputClass}
                  >
                    <option value="NONE">NONE</option>
                    {CHRONO_SYMBOLS.map((symbol) => (
                      <option key={symbol} value={symbol}>
                        {symbol}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <div className="mt-2">
                <p className="text-[9px] uppercase tracking-widest text-muted">Corridor mode</p>
                <div className="mt-1 grid grid-cols-2 gap-1 rounded border border-line bg-ink/60 p-1">
                  <button
                    type="button"
                    onClick={() => {
                      weaponModeRef.current = "asymmetric_corridor";
                      setWeaponMode("asymmetric_corridor");
                    }}
                    disabled={executing || round !== null}
                    className={
                      "rounded px-2 py-1.5 text-[9px] font-semibold disabled:opacity-50 " +
                      (weaponMode === "asymmetric_corridor" ? "bg-accent text-ink" : "text-muted hover:text-slate-100")
                    }
                  >
                    Mode A · Staggered
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      weaponModeRef.current = "virtual_probe";
                      setWeaponMode("virtual_probe");
                    }}
                    disabled={executing || round !== null}
                    className={
                      "rounded px-2 py-1.5 text-[9px] font-semibold disabled:opacity-50 " +
                      (weaponMode === "virtual_probe" ? "bg-accent text-ink" : "text-muted hover:text-slate-100")
                    }
                  >
                    Mode B · Virtual Probe
                  </button>
                </div>
              </div>
              <div className="mt-2 grid grid-cols-3 gap-2 rounded border border-line bg-ink/50 p-2">
                <Field label="Mode A anchor">
                  <input value="$0.45" readOnly className={inputClass} />
                </Field>
                <Field label="Mode A trap">
                  <input value="$0.35" readOnly className={inputClass} />
                </Field>
                <Field label="ACCU cannon">
                  <input value="5% · House $" readOnly className={inputClass} />
                </Field>
              </div>
              <div className="mt-2 rounded border border-emerald-400/30 bg-emerald-400/5 p-2 text-[9px] leading-relaxed text-muted">
                50% of every Tier-1 net win ≥ $0.50 is banked into the Vault. Once banked profit covers Deriv&apos;s ACCU
                minimum, a house-money 5% ACCU round fires automatically.
              </div>
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  onClick={toggleArmed}
                  disabled={!connected || (!armed && (executing || round !== null || cooling))}
                  className={
                    "flex-1 rounded px-3 py-2 text-xs font-bold disabled:opacity-40 " +
                    (armed
                      ? "border border-amber-400/50 bg-amber-400/10 text-amber-200"
                      : "border border-accent bg-accent text-ink")
                  }
                >
                  {connected ? (armed ? "Pause Vault" : "Arm Vault") : "Connect"}
                </button>
                <button
                  type="button"
                  onClick={resetSession}
                  disabled={executing || round !== null}
                  className="rounded border border-line px-3 py-2 text-xs text-muted disabled:opacity-40"
                >
                  Reset
                </button>
              </div>
            </section>

            <section className="rounded-lg border border-line bg-panel p-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold tracking-tight">Risk controls</h2>
                <span className="text-[9px] text-muted">
                  {isSlManual ? "Custom" : "Auto"} SL · {isTpManual ? "Custom" : "Auto"} TP
                </span>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <Field label="Stop loss">
                  <input
                    type="number"
                    min={0}
                    step={0.05}
                    value={stopLoss}
                    disabled={executing || round !== null}
                    onChange={(event) => {
                      setStopLoss(Math.max(0, Number(event.target.value) || 0));
                      setIsSlManual(true);
                    }}
                    className={inputClass}
                  />
                </Field>
                <Field label="Take profit">
                  <input
                    type="number"
                    min={0}
                    step={0.25}
                    value={takeProfit}
                    disabled={executing || round !== null}
                    onChange={(event) => {
                      setTakeProfit(Math.max(0, Number(event.target.value) || 0));
                      setIsTpManual(true);
                    }}
                    className={inputClass}
                  />
                </Field>
              </div>
            </section>

            <section className="rounded-lg border border-line bg-panel p-3">
              <h2 className="text-sm font-semibold tracking-tight">Two-tier telemetry</h2>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <div className="rounded border border-line bg-ink/50 px-2 py-1.5">
                  <p className="text-[8px] uppercase tracking-widest text-muted">Tier 1 banked</p>
                  <p className={"mt-0.5 font-mono text-sm " + (tier1BankedProfit >= 0 ? "text-emerald-300" : "text-danger")}>
                    {signedMoney(tier1BankedProfit, currency)}
                  </p>
                </div>
                <div className="rounded border border-line bg-ink/50 px-2 py-1.5">
                  <p className="text-[8px] uppercase tracking-widest text-muted">Session P&amp;L</p>
                  <p className={"mt-0.5 font-mono text-sm " + (pnl >= 0 ? "text-emerald-300" : "text-danger")}>
                    {signedMoney(pnl, currency)}
                  </p>
                </div>
              </div>
            </section>
          </aside>
        </div>

        <section className="rounded-lg border border-line bg-panel p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold tracking-tight">Grouped Chrono round log</h2>
              <p className="text-[10px] text-muted">Tier and Weapon details with corridor outcome and P&amp;L.</p>
            </div>
            <button
              type="button"
              onClick={downloadCsv}
              disabled={logs.length === 0}
              className="rounded border border-line px-2.5 py-1.5 text-[10px] font-semibold text-muted hover:text-slate-100 disabled:opacity-40"
            >
              Export CSV
            </button>
          </div>
          {logs.length === 0 ? (
            <p className="mt-3 rounded border border-dashed border-line px-3 py-6 text-center text-[11px] text-muted">
              No Chrono rounds settled yet.
            </p>
          ) : (
            <div className="mt-3 overflow-auto">
              <table className="w-full min-w-[820px] text-left text-[11px]">
                <thead className="text-[9px] uppercase tracking-widest text-muted">
                  <tr className="border-b border-line">
                    <th className="py-1.5 pr-2">Timestamp</th>
                    <th className="py-1.5 pr-2">Symbol</th>
                    <th className="py-1.5 pr-2">Tier &amp; Weapon</th>
                    <th className="py-1.5 pr-2">Outcome</th>
                    <th className="py-1.5 pr-2 text-right">Leg 1</th>
                    <th className="py-1.5 pr-2 text-right">Leg 2</th>
                    <th className="py-1.5 text-right">Net</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.map((row) => (
                    <tr key={row.id} className="border-b border-line/60 last:border-0">
                      <td className="py-1.5 pr-2 font-mono text-[9px] text-muted">
                        {new Date(row.timestamp).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                          second: "2-digit",
                        })}
                      </td>
                      <td className="py-1.5 pr-2 font-mono text-slate-200">{row.symbol}</td>
                      <td className="py-1.5 pr-2">
                        T{row.tier}: {row.weapon}
                      </td>
                      <td className="py-1.5 pr-2 text-emerald-300">{row.outcome}</td>
                      <td className="py-1.5 pr-2 text-right font-mono">{signedMoney(row.leg1Pnl, currency)}</td>
                      <td className="py-1.5 pr-2 text-right font-mono">{signedMoney(row.leg2Pnl, currency)}</td>
                      <td
                        className={
                          "py-1.5 text-right font-mono " + (row.netPnl >= 0 ? "text-emerald-300" : "text-danger")
                        }
                      >
                        {signedMoney(row.netPnl, currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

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
