/**
 * Page 03 — High-Probability DIGITMATCH Mesh Engine (#/mesh-hedge).
 *
 * Redesigned around Deriv's 9.09x DIGITMATCH payout surface across the 5 continuous
 * 1-second Volatility feeds (1HZ10V, 1HZ25V, 1HZ50V, 1HZ75V, 1HZ100V), featuring:
 * - Quantum Insured Cascade: $0.35 Stage-1 shield, 25% of gross Stage-1 payout reserved,
 *   with at most the remaining 75% allocated across Stage-2 MATCH and 70%-Cushion legs.
 * - Twin-Sniper Insured Net (20% 9.09x jackpot rate + 50% shield recovery = 70% covered).
 * - Baselines A, B, and C preserved with full live quoteBundle pricing & settlement audit.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import type { Account, ContractOffer, DerivSession, Quote, QuoteRequest, SymbolInfo, Tick } from "@/deriv";
import { DerivError, isRateLimit } from "@/deriv";
import { DigitCoverageMatrix } from "@/components/TransitionMeshCircle";
import SessionAdvisorModal from "@/components/SessionAdvisorModal";
import type { SessionAdvisorMode, SessionAdvisorState } from "@/components/SessionAdvisorModal";
import {
  MESH_1HZ_SYMBOLS,
  MESH_AUTO_SL,
  MESH_AUTO_TP,
  MESH_COOLDOWN_MS,
  MESH_DEFAULT_DROUGHT_THRESHOLD,
  MESH_HISTORY_COUNT,
  MESH_MODE_CATALOG,
  MESH_OUTCOME_LABEL,
  MESH_STAGGER_MS,
  MIN_STAKE,
  buildMeshArchitecturePlan,
  buildMeshAuditCsv,
  buildMeshStep2Legs,
  clamp,
  computeDigitDroughtProfile,
  computeMeshRoundSettlement,
  extractMeshSymbolSpec,
  formatQuote,
  getMeshModeInfo,
  lastDigit,
  meshSymbolCooldownRemaining,
  round2,
  settleMeshSymbolRound,
  sizeMeshBaseStake,
} from "@/utils/transitionMeshMath";
import type {
  DigitDroughtProfile,
  Mesh1HzSymbol,
  MeshAuditRow,
  MeshDigitContract,
  MeshModeId,
  MeshSymbolSpec,
  PlannedMeshLeg,
  SettledMeshLeg,
} from "@/utils/transitionMeshMath";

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
  bindContractListener: (handler: ((payload: any) => void) | null) => void;
}

type SymbolSelection = "AUTO" | Mesh1HzSymbol;

interface LiveOpenLeg {
  contractId: number;
  watchId: string;
  stage: 1 | 2;
  role: "sniper" | "cushion" | "door";
  contractType: MeshDigitContract;
  barrier: string | null;
  label: string;
  buyPrice: number;
  payout: number;
  collected: number;
  isSold: boolean;
}

interface ActiveMeshRound {
  id: number;
  mode: MeshModeId;
  symbol: Mesh1HzSymbol;
  decimals: number;
  stage: 1 | 2;
  transitioningStep2: boolean;
  step1Legs: LiveOpenLeg[];
  step2Legs: LiveOpenLeg[];
  settledDigit: number | null;
  startedAt: number;
}

interface FeedSnapshot {
  symbol: Mesh1HzSymbol;
  spot: number | null;
  decimals: number;
  profile: DigitDroughtProfile;
  error: string | null;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function extractExitDigit(payload: Record<string, unknown>, fallbackDecimals: number): number | null {
  const display =
    typeof payload.exit_tick_display_value === "string"
      ? payload.exit_tick_display_value.trim()
      : typeof payload.current_spot_display_value === "string"
        ? payload.current_spot_display_value.trim()
        : "";
  if (display.length > 0) {
    const ch = Number(display.slice(-1));
    if (Number.isInteger(ch) && ch >= 0 && ch <= 9) return ch;
  }
  const rawNum = Number(payload.exit_tick ?? payload.exit_spot ?? payload.current_spot ?? NaN);
  if (Number.isFinite(rawNum) && rawNum > 0) {
    return lastDigit(rawNum, fallbackDecimals);
  }
  return null;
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3" role="dialog" aria-modal="true" aria-label={title}>
      <div className="w-full max-w-lg rounded-lg border border-line bg-panel p-4 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <h3 className="text-sm font-semibold text-slate-100">{title}</h3>
          <button type="button" onClick={onClose} className="rounded border border-line px-2 py-1 text-[10px] text-muted hover:text-slate-100">
            Close
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export default function MeshHedgePage({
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
}: Props): ReactElement {
  // Hoist ALL useRef declarations at the very top of the component to guarantee zero TDZ or stale-closure bugs!
  const aliveRef = useRef(true);
  const connectedRef = useRef(connected);
  const accountIdRef = useRef(accountId);
  const accountKindRef = useRef(accountKind);
  const currencyRef = useRef(currency);
  const isArmedRef = useRef(false);
  const pausedRef = useRef(false);
  const coolingRef = useRef(false);
  const execRef = useRef(false);
  const realOkRef = useRef(false);
  const meshModeRef = useRef<MeshModeId>("quantum_cascade");
  const symbolSelectionRef = useRef<SymbolSelection>("AUTO");
  const baseStakeRef = useRef(MIN_STAKE);
  const profitScalingRef = useRef(true);
  const droughtThresholdRef = useRef(MESH_DEFAULT_DROUGHT_THRESHOLD);
  const stopLossRef = useRef(MESH_AUTO_SL);
  const takeProfitRef = useRef(MESH_AUTO_TP);

  // Atomic Multi-Leg Concurrency Lock & Telemetry Mirrors
  const activeMeshIdsRef = useRef<Set<number>>(new Set());
  const activeRoundRef = useRef<ActiveMeshRound | null>(null);
  const finalizingIdsRef = useRef<Set<number>>(new Set());
  const watchSubsRef = useRef<Map<number, string>>(new Map());
  const settleTimeoutRef = useRef<number | null>(null);
  const cooldownTimerRef = useRef<number | null>(null);

  // Cached 1HZ* Tick Arrays & Specs in useRef (Section 5.2)
  const historiesRef = useRef<Map<Mesh1HzSymbol, number[]>>(new Map());
  const specsRef = useRef<Map<Mesh1HzSymbol, MeshSymbolSpec>>(new Map());
  const specLoadingRef = useRef<Set<Mesh1HzSymbol>>(new Set());
  const streamIdsRef = useRef<Map<Mesh1HzSymbol, string>>(new Map());
  const activeStreamsRef = useRef<Set<Mesh1HzSymbol>>(new Set());
  const pendingStreamsRef = useRef<Set<Mesh1HzSymbol>>(new Set());
  const feedErrorsRef = useRef<Map<Mesh1HzSymbol, string>>(new Map());
  const staggerTimersRef = useRef<number[]>([]);
  const streamGenRef = useRef(0);
  const lastSymbolTradedRef = useRef<Mesh1HzSymbol | null>(null);
  const symbolRoundLedgerRef = useRef(new Map<string, { consecutiveStage1Misses: number; cooldownRoundsRemaining: number }>());
  const previousRoundPnlRef = useRef<number | null>(null);

  // Session Performance Counters
  const pnlRef = useRef(0);
  const totalShotsRef = useRef(0);
  const jackpotHitsRef = useRef(0);
  const cushionSavesRef = useRef(0);
  const greenRoundsRef = useRef(0);
  const lossRoundsRef = useRef(0);
  const roundCounterRef = useRef(0);
  const auditRef = useRef<MeshAuditRow[]>([]);
  const prevAccountRef = useRef(accountId);
  const maybeAutoFireRef = useRef<() => void>(() => undefined);

  // React UI State
  const [isArmed, setIsArmed] = useState(false);
  const [paused, setPaused] = useState(false);
  const [cooling, setCooling] = useState(false);
  const [meshMode, setMeshMode] = useState<MeshModeId>("quantum_cascade");
  const [symbolSelection, setSymbolSelection] = useState<SymbolSelection>("AUTO");
  const [focusedSymbol, setFocusedSymbol] = useState<Mesh1HzSymbol>("1HZ100V");
  const [baseStake, setBaseStake] = useState(MIN_STAKE);
  const [profitScaling, setProfitScaling] = useState(true);
  const [droughtThreshold, setDroughtThreshold] = useState(MESH_DEFAULT_DROUGHT_THRESHOLD);
  const [stopLoss, setStopLoss] = useState(MESH_AUTO_SL);
  const [takeProfit, setTakeProfit] = useState(MESH_AUTO_TP);
  const [feeds, setFeeds] = useState<FeedSnapshot[]>(() =>
    MESH_1HZ_SYMBOLS.map((sym) => ({
      symbol: sym,
      spot: null,
      decimals: 2,
      profile: computeDigitDroughtProfile([], 2),
      error: null,
    })),
  );
  const [activeRound, setActiveRound] = useState<ActiveMeshRound | null>(null);
  const [audit, setAudit] = useState<MeshAuditRow[]>([]);
  const [pnl, setPnl] = useState(0);
  const [previousRoundPnl, setPreviousRoundPnl] = useState<number | null>(null);
  const [symbolRoundLedger, setSymbolRoundLedger] = useState(symbolRoundLedgerRef.current);
  const [totalShots, setTotalShots] = useState(0);
  const [jackpotHits, setJackpotHits] = useState(0);
  const [cushionSaves, setCushionSaves] = useState(0);
  const [greenRounds, setGreenRounds] = useState(0);
  const [lossRounds, setLossRounds] = useState(0);
  const [phase, setPhase] = useState("Connect Deriv to initialize the 5-feed 1HZ* DIGITMATCH Mesh Engine.");
  const [confirmIntent, setConfirmIntent] = useState<"arm" | "single" | null>(null);
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [realOk, setRealOk] = useState(false);
  const [advisor, setAdvisor] = useState<SessionAdvisorState | null>(null);

  // Synchronously mirror all interactive settings into refs on every render (Section 5.4)
  connectedRef.current = connected;
  accountIdRef.current = accountId;
  accountKindRef.current = accountKind;
  currencyRef.current = currency;
  isArmedRef.current = isArmed;
  pausedRef.current = paused;
  coolingRef.current = cooling;
  realOkRef.current = realOk;
  meshModeRef.current = meshMode;
  symbolSelectionRef.current = symbolSelection;
  baseStakeRef.current = clamp(baseStake, MIN_STAKE, 0.7);
  profitScalingRef.current = profitScaling;
  droughtThresholdRef.current = clamp(Math.round(droughtThreshold), 0, 45);
  stopLossRef.current = Math.max(0.35, stopLoss);
  takeProfitRef.current = Math.max(0.35, takeProfit);

  const decimalsFor = useCallback(
    (sym: Mesh1HzSymbol): number => {
      const spec = specsRef.current.get(sym);
      if (spec) return spec.decimals;
      const info = symbols.find((s) => s.symbol === sym);
      if (info && info.pip > 0) return Math.min(4, Math.max(0, Math.round(-Math.log10(info.pip))));
      return 2;
    },
    [symbols],
  );

  const publishFeeds = useCallback(() => {
    const next: FeedSnapshot[] = MESH_1HZ_SYMBOLS.map((sym) => {
      const quotes = historiesRef.current.get(sym) ?? [];
      const dec = decimalsFor(sym);
      const profile = computeDigitDroughtProfile(quotes, dec);
      return {
        symbol: sym,
        spot: quotes.length > 0 ? quotes[quotes.length - 1] : null,
        decimals: dec,
        profile,
        error: feedErrorsRef.current.get(sym) ?? null,
      };
    });
    setFeeds(next);
  }, [decimalsFor]);

  const loadContractsSpec = useCallback(
    async (sym: Mesh1HzSymbol, gen: number) => {
      if (specsRef.current.has(sym) || specLoadingRef.current.has(sym)) return;
      const session = sessionRef.current;
      if (!session) return;
      specLoadingRef.current.add(sym);
      try {
        // Clean contracts_for payload: { contracts_for: symbol, req_id } ONLY (Section 5.1)
        const offers: ContractOffer[] = await session.contractsFor(sym);
        if (!aliveRef.current || gen !== streamGenRef.current) return;
        const spec = extractMeshSymbolSpec(sym, offers);
        specsRef.current.set(sym, spec);
        publishFeeds();
      } catch (err) {
        if (aliveRef.current && !isRateLimit(err)) {
          feedErrorsRef.current.set(sym, "contracts_for: " + errorText(err));
          publishFeeds();
        }
      } finally {
        specLoadingRef.current.delete(sym);
      }
    },
    [publishFeeds, sessionRef],
  );

  const startFeed = useCallback(
    async (sym: Mesh1HzSymbol, gen: number) => {
      const session = sessionRef.current;
      if (!session || !connectedRef.current) return;
      if (activeStreamsRef.current.has(sym) || pendingStreamsRef.current.has(sym)) return;
      pendingStreamsRef.current.add(sym);
      feedErrorsRef.current.delete(sym);

      // 1. Seed 100 ticks via ticks_history; on RateLimit fall back cleanly to { ticks: sym, subscribe: 1 }!
      try {
        const ticks: Tick[] = await session.history(sym, MESH_HISTORY_COUNT, "ticks");
        if (!aliveRef.current || gen !== streamGenRef.current) return;
        const cleanQuotes = ticks.map((t) => t.quote).filter((q) => Number.isFinite(q) && q > 0);
        const existing = historiesRef.current.get(sym) ?? [];
        historiesRef.current.set(sym, [...cleanQuotes, ...existing].slice(-MESH_HISTORY_COUNT));
        publishFeeds();
      } catch (err) {
        if (!isRateLimit(err) && aliveRef.current) {
          feedErrorsRef.current.set(sym, "history: " + errorText(err));
        }
      }

      if (!aliveRef.current || gen !== streamGenRef.current) {
        pendingStreamsRef.current.delete(sym);
        return;
      }

      // 2. Fetch clean contracts_for capability spec
      void loadContractsSpec(sym, gen);

      // 3. Subscribe live tick stream ({ ticks: sym, subscribe: 1 })
      try {
        const subId = await session.subscribeTicksFor(sym);
        if (!aliveRef.current || gen !== streamGenRef.current) {
          if (subId) void session.forget(subId).catch(() => undefined);
          return;
        }
        if (subId) streamIdsRef.current.set(sym, subId);
        activeStreamsRef.current.add(sym);
      } catch (err) {
        if (err instanceof DerivError && err.code === "AlreadySubscribed") {
          activeStreamsRef.current.add(sym);
        } else if (aliveRef.current && !isRateLimit(err)) {
          feedErrorsRef.current.set(sym, "stream: " + errorText(err));
          publishFeeds();
        }
      } finally {
        pendingStreamsRef.current.delete(sym);
      }
    },
    [loadContractsSpec, publishFeeds, sessionRef],
  );

  const showAdvisor = useCallback((mode: SessionAdvisorMode, nextBundleCost?: number) => {
    isArmedRef.current = false;
    setIsArmed(false);
    pausedRef.current = true;
    setPaused(true);
    if (cooldownTimerRef.current !== null) {
      window.clearTimeout(cooldownTimerRef.current);
      cooldownTimerRef.current = null;
    }
    coolingRef.current = false;
    setCooling(false);
    setAdvisor({
      mode,
      pnl: pnlRef.current,
      wins: greenRoundsRef.current,
      losses: lossRoundsRef.current,
      peakLevel: 0,
      stopLoss: stopLossRef.current,
      takeProfit: takeProfitRef.current,
      nextBundleCost,
    });
  }, []);

  const forgetRoundWatches = useCallback(() => {
    const session = sessionRef.current;
    if (session) {
      for (const subId of watchSubsRef.current.values()) {
        if (subId) void session.forget(subId).catch(() => undefined);
      }
    }
    watchSubsRef.current.clear();
  }, [sessionRef]);

  const quoteAndBuyMeshStage = useCallback(
    async (
      planned: readonly PlannedMeshLeg[],
      stage: 1 | 2,
      maxTotalAsk?: number,
    ): Promise<LiveOpenLeg[]> => {
      const session = sessionRef.current;
      if (!session || planned.length === 0) return [];
      const acctCurrency = currencyRef.current || "USD";

      // Strict Contract Parameter Hygiene (Section 5.3):
      // duration: 1, durationUnit: "t", single-digit string barrier ("0"-"9"), delete barrier2!
      const requests: QuoteRequest[] = planned.map((leg) => {
        const req: QuoteRequest & { barrier2?: unknown } = {
          symbol: leg.symbol,
          contract: leg.contractType,
          duration: 1,
          durationUnit: "t",
          stake: leg.stake,
          currency: acctCurrency,
        };
        if (leg.barrier !== null) {
          const cleanDigit = Math.trunc(clamp(Number(leg.barrier), 0, 9));
          req.barrier = String(cleanDigit);
        }
        delete req.barrier2;
        return req;
      });

      const quotes: Quote[] = await session.quoteBundle(requests);
      if (maxTotalAsk !== undefined) {
        const quotedTotal = quotes.reduce((sum, quote) => sum + quote.ask, 0);
        if (
          quotes.some((quote) => !Number.isFinite(quote.ask) || quote.ask < 0) ||
          !Number.isFinite(quotedTotal) ||
          quotedTotal > maxTotalAsk + 1e-9
        ) {
          throw new Error("Quoted Step-2 cost exceeds the reserved 75% payout budget.");
        }
      }
      const buyResults = await Promise.allSettled(quotes.map((q) => session.buy(q.id, q.ask)));

      const opened: LiveOpenLeg[] = [];
      buyResults.forEach((res, idx) => {
        if (res.status === "fulfilled") {
          const id = res.value;
          const spec = planned[idx];
          const quote = quotes[idx];
          activeMeshIdsRef.current.add(id);
          opened.push({
            contractId: id,
            watchId: "",
            stage,
            role: spec.role,
            contractType: spec.contractType,
            barrier: spec.barrier,
            label: spec.label,
            buyPrice: quote.ask,
            payout: quote.payout,
            collected: 0,
            isSold: false,
          });
        }
      });

      await Promise.all(
        opened.map(async (leg) => {
          try {
            const subId = await session.watch(leg.contractId);
            if (subId) {
              if (activeMeshIdsRef.current.has(leg.contractId)) {
                leg.watchId = subId;
                watchSubsRef.current.set(leg.contractId, subId);
              } else {
                void session.forget(subId).catch(() => undefined);
              }
            }
          } catch {
            /* contract may have settled instantaneously before watch ack */
          }
        }),
      );

      return opened;
    },
    [sessionRef],
  );

  const finalizeMeshRound = useCallback(
    (round: ActiveMeshRound) => {
      if (finalizingIdsRef.current.has(round.id)) return;
      // Atomic Multi-Leg Invariant (Section 5.4): NEVER finalize while ANY leg is still open!
      if (activeMeshIdsRef.current.size > 0) return;
      finalizingIdsRef.current.add(round.id);

      if (settleTimeoutRef.current !== null) {
        window.clearTimeout(settleTimeoutRef.current);
        settleTimeoutRef.current = null;
      }
      forgetRoundWatches();

      const toSettled = (l: LiveOpenLeg): SettledMeshLeg => ({
        role: l.role,
        contractType: l.contractType,
        barrier: l.barrier,
        buyPrice: l.buyPrice,
        collected: l.collected,
      });

      const summary = computeMeshRoundSettlement({
        mode: round.mode,
        step1Legs: round.step1Legs.map(toSettled),
        step2Legs: round.step2Legs.map(toSettled),
      });
      const stage1Cost = round2(round.step1Legs.reduce((sum, leg) => sum + leg.buyPrice, 0));
      const stage1Collected = round2(round.step1Legs.reduce((sum, leg) => sum + leg.collected, 0));
      const stage1Result =
        round.mode === "quantum_cascade"
          ? stage1Collected > stage1Cost + 0.01
            ? "win"
            : "miss"
          : null;
      const nextSymbolRoundLedger = settleMeshSymbolRound(
        symbolRoundLedgerRef.current,
        round.symbol,
        stage1Result,
      );
      symbolRoundLedgerRef.current = nextSymbolRoundLedger;
      setSymbolRoundLedger(nextSymbolRoundLedger);

      const modeInfo = getMeshModeInfo(round.mode);
      const allExecutedLegs = [...round.step1Legs, ...round.step2Legs];
      const legsSummary = allExecutedLegs
        .map((l) => (l.stage === 2 ? "[S2] " : "") + l.label + " ($" + l.buyPrice.toFixed(2) + ")")
        .join(" + ");

      let finalDigit = round.settledDigit;
      if (finalDigit === null) {
        const hist = historiesRef.current.get(round.symbol) ?? [];
        if (hist.length > 0) finalDigit = lastDigit(hist[hist.length - 1], round.decimals);
      }

      const row: MeshAuditRow = {
        id: round.id,
        timestamp: new Date().toISOString(),
        modeName: modeInfo.shortName,
        symbol: round.symbol,
        legsSummary,
        settledDigit: finalDigit,
        jackpotHits: summary.jackpotHits,
        totalOutlay: summary.totalPrincipalStaked,
        netRoundPnl: summary.netRoundPnl,
        outcome: summary.outcome,
      };

      const nextAudit = [row, ...auditRef.current].slice(0, 250);
      auditRef.current = nextAudit;
      setAudit(nextAudit);

      const nextPnl = round2(pnlRef.current + summary.netRoundPnl);
      pnlRef.current = nextPnl;
      setPnl(nextPnl);
      previousRoundPnlRef.current = summary.netRoundPnl;
      setPreviousRoundPnl(summary.netRoundPnl);

      totalShotsRef.current += 1;
      setTotalShots(totalShotsRef.current);

      if (summary.jackpotHits > 0) {
        jackpotHitsRef.current += summary.jackpotHits;
        setJackpotHits(jackpotHitsRef.current);
      }
      if (summary.cushionSaves > 0) {
        cushionSavesRef.current += summary.cushionSaves;
        setCushionSaves(cushionSavesRef.current);
      }
      if (summary.netRoundPnl > 0) {
        greenRoundsRef.current += 1;
        setGreenRounds(greenRoundsRef.current);
      } else if (summary.netRoundPnl < 0) {
        lossRoundsRef.current += 1;
        setLossRounds(lossRoundsRef.current);
      }

      lastSymbolTradedRef.current = round.symbol;
      activeRoundRef.current = null;
      setActiveRound(null);
      execRef.current = false;

      if (nextPnl >= takeProfitRef.current) {
        showAdvisor("TP_HIT");
        setPhase("Take Profit reached (+" + nextPnl.toFixed(2) + " USD) — Mesh paused.");
        return;
      }
      if (nextPnl <= -stopLossRef.current) {
        showAdvisor(greenRoundsRef.current > 0 ? "SL_PARTIAL_WINS" : "SL_ZERO_WINS");
        setPhase("Stop Loss reached (" + nextPnl.toFixed(2) + " USD) — Mesh paused.");
        return;
      }

      coolingRef.current = true;
      setCooling(true);
      setPhase(
        MESH_OUTCOME_LABEL[summary.outcome] +
          " (" +
          (summary.netRoundPnl >= 0 ? "+$" : "-$") +
          Math.abs(summary.netRoundPnl).toFixed(2) +
          ") — 1.8s cooldown.",
      );
      if (cooldownTimerRef.current !== null) window.clearTimeout(cooldownTimerRef.current);
      cooldownTimerRef.current = window.setTimeout(() => {
        cooldownTimerRef.current = null;
        coolingRef.current = false;
        setCooling(false);
        if (!aliveRef.current || pausedRef.current) return;
        setPhase(
          isArmedRef.current
            ? "ARMED — scanning 5 × 1HZ feeds for high-probability DIGITMATCH setups."
            : "Round settled — ready.",
        );
        maybeAutoFireRef.current();
      }, MESH_COOLDOWN_MS);
    },
    [forgetRoundWatches, showAdvisor],
  );

  const launchStep2HouseMoney = useCallback(
    async (round: ActiveMeshRound, actualStep1Payout: number) => {
      if (!aliveRef.current || !connectedRef.current) {
        round.transitioningStep2 = false;
        finalizeMeshRound(round);
        return;
      }
      const quotes = historiesRef.current.get(round.symbol) ?? [];
      const profile = computeDigitDroughtProfile(quotes, round.decimals);
      const spec = specsRef.current.get(round.symbol);
      const minS = spec?.minStake ?? MIN_STAKE;
      const unitStake = sizeMeshBaseStake({
        sessionPnl: pnlRef.current,
        previousRoundPnl: previousRoundPnlRef.current,
        requestedBase: baseStakeRef.current,
        minStake: minS,
        profitScaling: profitScalingRef.current,
      });

      const step2Plan = buildMeshStep2Legs({
        mode: round.mode,
        symbol: round.symbol,
        step1Payout: actualStep1Payout,
        baseStake: unitStake,
        minStake: minS,
        profile,
      });

      if (step2Plan.legs.length === 0) {
        round.transitioningStep2 = false;
        if (round.mode === "quantum_cascade") {
          setPhase(
            "STEP 1 WON $" + actualStep1Payout.toFixed(2) + " — locked $" +
              step2Plan.lockedProfit.toFixed(2) + " (25%); Step 2 skipped because the 75% budget is below the two-leg minimum.",
          );
        }
        finalizeMeshRound(round);
        return;
      }

      setPhase(
        round.mode === "quantum_cascade"
          ? "STEP 1 WON $" +
            actualStep1Payout.toFixed(2) +
            " → locked $" +
            step2Plan.lockedProfit.toFixed(2) +
            " (25%); Step-2 spend capped at $" +
            step2Plan.allocatedBudget.toFixed(2) + " (" + step2Plan.legs.map((l) => l.label).join(" + ") + ")…"
          : "STEP 1 WON $" +
            actualStep1Payout.toFixed(2) +
            " → deploying house-money Step-2 Mesh (" +
            step2Plan.legs.map((l) => l.label).join(" + ") +
            ")…",
      );

      try {
        const openedStep2 = await quoteAndBuyMeshStage(
          step2Plan.legs,
          2,
          round.mode === "quantum_cascade" ? step2Plan.allocatedBudget : undefined,
        );
        round.stage = 2;
        round.step2Legs = openedStep2;
        round.transitioningStep2 = false;
        activeRoundRef.current = { ...round };
        setActiveRound({ ...round });

        if (openedStep2.length === 0 || activeMeshIdsRef.current.size === 0) {
          finalizeMeshRound(round);
        }
      } catch (err) {
        // Step 1 winnings remain safely banked in balance if Step-2 quote/buy is rejected!
        round.transitioningStep2 = false;
        onNotice("Step-2 house-money leg skipped (" + errorText(err) + "); Step-1 payout banked.", "ok");
        finalizeMeshRound(round);
      }
    },
    [finalizeMeshRound, onNotice, quoteAndBuyMeshStage],
  );

  const handleContractUpdate = useCallback(
    (rawPayload: any) => {
      const src =
        rawPayload && typeof rawPayload.proposal_open_contract === "object" && rawPayload.proposal_open_contract !== null
          ? rawPayload.proposal_open_contract
          : rawPayload;
      if (!src || typeof src !== "object") return;
      const id = Number(src.contract_id);
      if (!Number.isFinite(id) || id <= 0) return;

      const cur = activeRoundRef.current;
      if (!cur) return;

      const allLegs = [...cur.step1Legs, ...cur.step2Legs];
      const targetLeg = allLegs.find((l) => l.contractId === id);
      if (!targetLeg) return;

      const buyPrice = Number(src.buy_price);
      if (Number.isFinite(buyPrice) && buyPrice > 0) targetLeg.buyPrice = buyPrice;
      const payout = Number(src.payout);
      if (Number.isFinite(payout) && payout > 0) targetLeg.payout = payout;

      const status = typeof src.status === "string" ? src.status.toLowerCase() : "";
      const isSold =
        Number(src.is_sold) === 1 ||
        src.is_sold === true ||
        src.is_sold === "1" ||
        status === "won" ||
        status === "lost" ||
        status === "sold";

      if (!isSold) {
        setActiveRound({ ...cur });
        return;
      }

      if (!targetLeg.isSold) {
        targetLeg.isSold = true;
        const sellPrice = Number(src.sell_price);
        const profitVal = Number(src.profit);
        if (Number.isFinite(sellPrice) && sellPrice >= 0) {
          targetLeg.collected = round2(sellPrice);
        } else if (status === "won") {
          targetLeg.collected = round2(targetLeg.payout);
        } else if (Number.isFinite(profitVal) && profitVal > -targetLeg.buyPrice + 0.005) {
          targetLeg.collected = round2(Math.max(0, targetLeg.buyPrice + profitVal));
        } else {
          targetLeg.collected = 0;
        }

        const exitDigit = extractExitDigit(src as Record<string, unknown>, cur.decimals);
        if (exitDigit !== null) cur.settledDigit = exitDigit;

        activeMeshIdsRef.current.delete(id);
        const watchId = watchSubsRef.current.get(id);
        if (watchId) {
          watchSubsRef.current.delete(id);
          void sessionRef.current?.forget(watchId).catch(() => undefined);
        }
      }

      activeRoundRef.current = { ...cur };
      setActiveRound({ ...cur });

      // Wait until ALL currently active contract IDs settle before advancing or finalizing!
      if (activeMeshIdsRef.current.size > 0 || cur.transitioningStep2) return;

      const modeInfo = getMeshModeInfo(cur.mode);
      if (modeInfo.isTwoStep && cur.stage === 1 && cur.step2Legs.length === 0) {
        const actualStep1Collected = round2(
          cur.step1Legs.reduce((sum, l) => sum + Math.max(0, l.collected), 0),
        );
        const step1Cost = round2(cur.step1Legs.reduce((sum, l) => sum + l.buyPrice, 0));
        if (actualStep1Collected > step1Cost + 0.01) {
          cur.transitioningStep2 = true;
          activeRoundRef.current = { ...cur };
          setActiveRound({ ...cur });
          void launchStep2HouseMoney(cur, actualStep1Collected);
          return;
        }
      }

      finalizeMeshRound(cur);
    },
    [finalizeMeshRound, launchStep2HouseMoney, sessionRef],
  );

  useEffect(() => {
    bindContractListener(handleContractUpdate);
    return () => bindContractListener(null);
  }, [bindContractListener, handleContractUpdate]);

  const executeMeshRound = useCallback(
    async (targetSymbol: Mesh1HzSymbol, origin: "auto" | "manual") => {
      if (
        !aliveRef.current ||
        !connectedRef.current ||
        execRef.current ||
        activeRoundRef.current !== null ||
        activeMeshIdsRef.current.size > 0 ||
        pausedRef.current ||
        coolingRef.current
      ) {
        return;
      }

      const session = sessionRef.current;
      if (!session) return;

      const quotes = historiesRef.current.get(targetSymbol) ?? [];
      const dec = decimalsFor(targetSymbol);
      const profile = computeDigitDroughtProfile(quotes, dec);
      if (!profile.ready) {
        if (origin === "manual") {
          onNotice(targetSymbol + " is warming up (" + profile.totalTicks + "/25 ticks).", "bad");
        }
        return;
      }

      const spec = specsRef.current.get(targetSymbol);
      const minS = spec?.minStake ?? MIN_STAKE;
      if (meshSymbolCooldownRemaining(symbolRoundLedgerRef.current, targetSymbol) > 0) {
        if (origin === "manual") {
          onNotice(
            targetSymbol + " is on a " + meshSymbolCooldownRemaining(symbolRoundLedgerRef.current, targetSymbol) + "-round Stage-1 cooldown.",
            "bad",
          );
        }
        return;
      }

      const unitStake = sizeMeshBaseStake({
        sessionPnl: pnlRef.current,
        previousRoundPnl: previousRoundPnlRef.current,
        requestedBase: baseStakeRef.current,
        minStake: minS,
        profitScaling: profitScalingRef.current,
      });
      if (unitStake + 1e-9 < minS) {
        setPhase(targetSymbol + " skipped — venue minimum exceeds the $" + unitStake.toFixed(2) + " Principal Shield.");
        if (origin === "manual") {
          onNotice(targetSymbol + " requires a minimum stake above the protected base amount.", "bad");
        }
        return;
      }

      const plan = buildMeshArchitecturePlan({
        mode: meshModeRef.current,
        symbol: targetSymbol,
        baseStake: unitStake,
        minStake: minS,
        profile,
      });

      // Pre-flight Stop-Loss Headroom Check
      if (pnlRef.current - plan.principalAtRisk < -stopLossRef.current - 0.02) {
        showAdvisor(
          greenRoundsRef.current > 0 ? "SL_PARTIAL_WINS" : "SL_ZERO_WINS",
          plan.principalAtRisk,
        );
        onNotice(
          "SL Headroom Guard: $" +
            plan.principalAtRisk.toFixed(2) +
            " max risk exceeds remaining Stop-Loss headroom.",
          "bad",
        );
        return;
      }

      execRef.current = true;
      setFocusedSymbol(targetSymbol);
      setPhase(
        "Firing " +
          getMeshModeInfo(plan.mode).shortName +
          " on " +
          targetSymbol +
          " (" +
          plan.step1Legs.map((l) => l.label).join(" + ") +
          ")…",
      );

      try {
        const openedStep1 = await quoteAndBuyMeshStage(plan.step1Legs, 1);
        if (openedStep1.length === 0) {
          execRef.current = false;
          setPhase("Order rejected by Deriv — ready.");
          if (origin === "manual") onNotice("Deriv rejected the mesh leg(s).", "bad");
          return;
        }

        const round: ActiveMeshRound = {
          id: ++roundCounterRef.current,
          mode: plan.mode,
          symbol: targetSymbol,
          decimals: dec,
          stage: 1,
          transitioningStep2: false,
          step1Legs: openedStep1,
          step2Legs: [],
          settledDigit: null,
          startedAt: Date.now(),
        };
        activeRoundRef.current = round;
        setActiveRound(round);
        setPhase(
          "LIVE on " +
            targetSymbol +
            " — awaiting 1-tick settlement (" +
            openedStep1.length +
            " leg" +
            (openedStep1.length === 1 ? "" : "s") +
            ")…",
        );

        if (settleTimeoutRef.current !== null) window.clearTimeout(settleTimeoutRef.current);
        settleTimeoutRef.current = window.setTimeout(() => {
          if (activeMeshIdsRef.current.size === 0) return;
          isArmedRef.current = false;
          setIsArmed(false);
          forgetRoundWatches();
          activeMeshIdsRef.current.clear();
          activeRoundRef.current = null;
          setActiveRound(null);
          execRef.current = false;
          setPhase("Paused: Deriv settlement timeout (25s).");
          onNotice("Settlement timed out after 25s; auto-execution paused safely.", "bad");
        }, 25_000);
      } catch (err) {
        execRef.current = false;
        setPhase("Execution skipped: " + errorText(err));
        if (origin === "manual" && !isRateLimit(err)) {
          onNotice("Mesh execution error: " + errorText(err), "bad");
        }
      }
    },
    [decimalsFor, forgetRoundWatches, onNotice, quoteAndBuyMeshStage, sessionRef, showAdvisor],
  );

  const pickBestCandidateSymbol = useCallback((): Mesh1HzSymbol | null => {
    const sel = symbolSelectionRef.current;
    if (sel !== "AUTO") {
      const q = historiesRef.current.get(sel) ?? [];
      const p = computeDigitDroughtProfile(q, decimalsFor(sel));
      if (!p.ready || p.maxDrought < droughtThresholdRef.current) return null;
      if (meshSymbolCooldownRemaining(symbolRoundLedgerRef.current, sel) > 0) return null;
      const minStake = specsRef.current.get(sel)?.minStake ?? MIN_STAKE;
      const stake = sizeMeshBaseStake({
        sessionPnl: pnlRef.current,
        previousRoundPnl: previousRoundPnlRef.current,
        requestedBase: baseStakeRef.current,
        minStake,
        profitScaling: profitScalingRef.current,
      });
      if (stake + 1e-9 < minStake) return null;
      return sel;
    }

    const candidates: Array<{ sym: Mesh1HzSymbol; score: number }> = [];
    for (const sym of MESH_1HZ_SYMBOLS) {
      if (meshSymbolCooldownRemaining(symbolRoundLedgerRef.current, sym) > 0) continue;
      const q = historiesRef.current.get(sym) ?? [];
      const p = computeDigitDroughtProfile(q, decimalsFor(sym));
      if (!p.ready) continue;
      if (p.maxDrought < droughtThresholdRef.current) continue;
      const minStake = specsRef.current.get(sym)?.minStake ?? MIN_STAKE;
      const stake = sizeMeshBaseStake({
        sessionPnl: pnlRef.current,
        previousRoundPnl: previousRoundPnlRef.current,
        requestedBase: baseStakeRef.current,
        minStake,
        profitScaling: profitScalingRef.current,
      });
      if (stake + 1e-9 < minStake) continue;
      // Rotate naturally across the active 1HZ feeds when drought scores are close
      const repeatPenalty = lastSymbolTradedRef.current === sym ? 3.5 : 0;
      const score = p.maxDrought * 0.65 + p.top3MeanDrought * 0.35 - repeatPenalty;
      candidates.push({ sym, score });
    }
    candidates.sort((a, b) => b.score - a.score);
    return candidates[0]?.sym ?? null;
  }, [decimalsFor]);

  const maybeAutoFire = useCallback(() => {
    if (
      !aliveRef.current ||
      !connectedRef.current ||
      !isArmedRef.current ||
      pausedRef.current ||
      coolingRef.current ||
      execRef.current ||
      activeRoundRef.current !== null ||
      activeMeshIdsRef.current.size > 0
    ) {
      return;
    }
    const candidate = pickBestCandidateSymbol();
    if (!candidate) {
      setPhase(
        "ARMED — waiting for 1HZ* digit drought ≥ " + droughtThresholdRef.current + "t.",
      );
      return;
    }
    void executeMeshRound(candidate, "auto");
  }, [executeMeshRound, pickBestCandidateSymbol]);
  maybeAutoFireRef.current = maybeAutoFire;

  // Staggered 300ms 5-Feed Initialization & Cleanup (Section 5.2)
  useEffect(() => {
    const session = sessionRef.current;
    if (!connected || !session) return;

    const gen = ++streamGenRef.current;
    const onAnyTick = (sym: string, tick: Tick) => {
      if (!aliveRef.current || !Number.isFinite(tick.quote) || tick.quote <= 0) return;
      if (!(MESH_1HZ_SYMBOLS as readonly string[]).includes(sym)) return;
      const typedSym = sym as Mesh1HzSymbol;
      const prev = historiesRef.current.get(typedSym) ?? [];
      historiesRef.current.set(typedSym, [...prev, tick.quote].slice(-MESH_HISTORY_COUNT));
      publishFeeds();
      maybeAutoFireRef.current();
    };
    session.onTickAny = onAnyTick;

    MESH_1HZ_SYMBOLS.forEach((sym, idx) => {
      if (idx === 0) {
        void startFeed(sym, gen);
        return;
      }
      const timer = window.setTimeout(() => {
        staggerTimersRef.current = staggerTimersRef.current.filter((t) => t !== timer);
        if (aliveRef.current && gen === streamGenRef.current) {
          void startFeed(sym, gen);
        }
      }, idx * MESH_STAGGER_MS);
      staggerTimersRef.current.push(timer);
    });

    return () => {
      if (session.onTickAny === onAnyTick) session.onTickAny = null;
      for (const t of staggerTimersRef.current) window.clearTimeout(t);
      staggerTimersRef.current = [];
      for (const subId of streamIdsRef.current.values()) {
        if (subId) void session.forget(subId).catch(() => undefined);
      }
      streamIdsRef.current.clear();
      activeStreamsRef.current.clear();
      pendingStreamsRef.current.clear();
    };
  }, [connected, publishFeeds, sessionRef, startFeed]);

  useEffect(() => {
    aliveRef.current = true;
    document.title = "DIGITMATCH Mesh Engine | Deriv Quant Platform";
    return () => {
      aliveRef.current = false;
      document.title = "Deriv Quant Platform";
      if (settleTimeoutRef.current !== null) window.clearTimeout(settleTimeoutRef.current);
      if (cooldownTimerRef.current !== null) window.clearTimeout(cooldownTimerRef.current);
      forgetRoundWatches();
    };
  }, [forgetRoundWatches]);

  useEffect(() => {
    if (prevAccountRef.current && prevAccountRef.current !== accountId) {
      isArmedRef.current = false;
      setIsArmed(false);
      realOkRef.current = false;
      setRealOk(false);
      setConfirmIntent(null);
      setPhase("Account switched — ready.");
    }
    prevAccountRef.current = accountId;
  }, [accountId]);

  const toggleArm = useCallback(() => {
    if (!connectedRef.current) {
      onConnect();
      return;
    }
    if (isArmedRef.current) {
      isArmedRef.current = false;
      setIsArmed(false);
      setPhase("PAUSED — active contracts settle cleanly; manual shot stays enabled.");
      return;
    }
    if (pausedRef.current) {
      onNotice("Reset the session ledger after an SL/TP stop before re-arming.", "bad");
      return;
    }
    if (accountKindRef.current === "real" && !realOkRef.current) {
      setConfirmChecked(false);
      setConfirmIntent("arm");
      return;
    }
    isArmedRef.current = true;
    setIsArmed(true);
    setPhase("ARMED — scanning 5 × 1HZ feeds for high-probability DIGITMATCH setups.");
    maybeAutoFireRef.current();
  }, [onConnect, onNotice]);

  const triggerManualShot = useCallback(
    (sym?: Mesh1HzSymbol) => {
      if (!connectedRef.current) {
        onConnect();
        return;
      }
      if (pausedRef.current || execRef.current || activeRoundRef.current !== null || coolingRef.current) return;
      if (accountKindRef.current === "real" && !realOkRef.current) {
        if (sym) setFocusedSymbol(sym);
        setConfirmChecked(false);
        setConfirmIntent("single");
        return;
      }
      const chosen =
        sym ??
        (symbolSelectionRef.current === "AUTO" ? focusedSymbol : symbolSelectionRef.current);
      void executeMeshRound(chosen, "manual");
    },
    [executeMeshRound, focusedSymbol, onConnect],
  );

  const confirmRealExecution = useCallback(() => {
    if (!confirmIntent || !confirmChecked) return;
    realOkRef.current = true;
    setRealOk(true);
    const intent = confirmIntent;
    setConfirmIntent(null);
    setConfirmChecked(false);
    if (intent === "arm") {
      isArmedRef.current = true;
      setIsArmed(true);
      setPhase("ARMED — scanning 5 × 1HZ feeds for high-probability DIGITMATCH setups.");
      maybeAutoFireRef.current();
    } else {
      const chosen = symbolSelectionRef.current === "AUTO" ? focusedSymbol : symbolSelectionRef.current;
      void executeMeshRound(chosen, "manual");
    }
  }, [confirmChecked, confirmIntent, executeMeshRound, focusedSymbol]);

  const resetSession = useCallback(() => {
    if (activeRoundRef.current !== null || activeMeshIdsRef.current.size > 0 || execRef.current) return;
    isArmedRef.current = false;
    setIsArmed(false);
    pausedRef.current = false;
    setPaused(false);
    pnlRef.current = 0;
    previousRoundPnlRef.current = null;
    setPreviousRoundPnl(null);
    symbolRoundLedgerRef.current = new Map();
    setSymbolRoundLedger(symbolRoundLedgerRef.current);
    totalShotsRef.current = 0;
    jackpotHitsRef.current = 0;
    cushionSavesRef.current = 0;
    greenRoundsRef.current = 0;
    lossRoundsRef.current = 0;
    auditRef.current = [];
    setPnl(0);
    setTotalShots(0);
    setJackpotHits(0);
    setCushionSaves(0);
    setGreenRounds(0);
    setLossRounds(0);
    setAudit([]);
    setAdvisor(null);
    setPhase("Session reset — $0.35 Principal Shield active.");
  }, []);

  const exportCsv = useCallback(() => {
    if (auditRef.current.length === 0) return;
    const csv = buildMeshAuditCsv(auditRef.current);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "mesh-hedge-digitmatch-" + new Date().toISOString().slice(0, 10) + ".csv";
    a.click();
    URL.revokeObjectURL(url);
  }, []);

  // Active / Focused Symbol Preview Plan
  const activeDisplaySymbol: Mesh1HzSymbol = activeRound
    ? activeRound.symbol
    : symbolSelection === "AUTO"
      ? focusedSymbol
      : symbolSelection;

  const focusedFeed = useMemo(
    () => feeds.find((f) => f.symbol === activeDisplaySymbol) ?? feeds[0],
    [activeDisplaySymbol, feeds],
  );

  const effectiveUnitStake = useMemo(() => {
    const spec = specsRef.current.get(activeDisplaySymbol);
    return sizeMeshBaseStake({
      sessionPnl: pnl,
      previousRoundPnl,
      requestedBase: baseStake,
      minStake: spec?.minStake ?? MIN_STAKE,
      profitScaling,
    });
  }, [activeDisplaySymbol, baseStake, pnl, previousRoundPnl, profitScaling]);

  const previewPlan = useMemo(
    () =>
      buildMeshArchitecturePlan({
        mode: meshMode,
        symbol: activeDisplaySymbol,
        baseStake: effectiveUnitStake,
        minStake: specsRef.current.get(activeDisplaySymbol)?.minStake ?? MIN_STAKE,
        profile: focusedFeed.profile,
      }),
    [activeDisplaySymbol, effectiveUnitStake, focusedFeed.profile, meshMode],
  );

  const modeInfo = getMeshModeInfo(meshMode);
  const currencyCode = currency || "USD";
  const busy = activeRound !== null || activeMeshIdsRef.current.size > 0;
  const combinedHitRatePct =
    totalShots > 0
      ? round2(((greenRounds + cushionSaves) / totalShots) * 100)
      : null;
  const tpHeadroom = round2(Math.max(0, takeProfit - pnl));
  const slHeadroom = round2(Math.max(0, stopLoss + pnl));
  const spotFormatted =
    focusedFeed.spot !== null ? formatQuote(focusedFeed.spot, focusedFeed.decimals) : "—";

  return (
    <div className="min-h-full w-full max-w-full overflow-x-hidden p-2.5 sm:p-4 lg:p-5">
      <div className="mx-auto max-w-[1500px] min-w-0 space-y-3 sm:space-y-4">
        {/* Command Header & Mobile-First Master ARM / PAUSE Control */}
        <header className="rounded-lg border border-line bg-panel/70 p-3 sm:p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="rounded-full border border-emerald-400/40 bg-emerald-400/10 px-2 py-0.5 text-[9px] font-bold uppercase tracking-widest text-emerald-300">
                  Page 03 · 9.09× DIGITMATCH Mesh
                </span>
                <span className="rounded-full border border-sky-400/35 bg-sky-400/10 px-2 py-0.5 text-[9px] font-semibold uppercase tracking-widest text-sky-300">
                  {modeInfo.badge}
                </span>
                <span className="rounded-full border border-line px-2 py-0.5 text-[9px] font-semibold uppercase tracking-widest text-muted">
                  Zero Martingale · Memoryless PRNG Honest
                </span>
              </div>
              <h1 className="mt-2 text-lg font-semibold tracking-tight text-slate-100 sm:text-2xl">
                HIGH-PROBABILITY DIGITMATCH MESH ENGINE
              </h1>
              <p className="mt-1 max-w-3xl text-xs leading-relaxed text-muted">{modeInfo.summary}</p>
            </div>

            <div className="flex w-full flex-wrap items-center justify-between gap-2 sm:w-auto sm:justify-end">
              <div className="flex flex-wrap items-center gap-1.5">
                <select
                  value={accountId}
                  onChange={(e) => {
                    if (!busy && e.target.value) onAccountChange(e.target.value);
                  }}
                  disabled={busy || accounts.length === 0}
                  aria-label="Deriv account"
                  className="max-w-[155px] rounded border border-line bg-ink px-2 py-1.5 font-mono text-[10px] text-slate-200 disabled:opacity-50"
                >
                  {accounts.length === 0 ? <option value="">No account</option> : null}
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.kind.toUpperCase()} · {a.id}
                    </option>
                  ))}
                </select>
                <span className="rounded border border-line bg-ink px-2 py-1 font-mono text-[10px] text-slate-200">
                  {balance === null ? "—" : "$" + balance.toFixed(2)} {currencyCode}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => triggerManualShot()}
                  disabled={!connected || busy || cooling || paused || !focusedFeed.profile.ready}
                  className="rounded border border-sky-400/50 bg-sky-400/15 px-3 py-2 text-xs font-semibold text-sky-200 hover:bg-sky-400/25 disabled:opacity-40"
                >
                  FIRE 1× MESH
                </button>
                <button
                  type="button"
                  onClick={toggleArm}
                  disabled={connected && !isArmed && busy}
                  className={
                    "rounded px-4 py-2 text-xs font-bold tracking-wide transition disabled:opacity-40 " +
                    (!connected
                      ? "border border-accent bg-accent text-ink"
                      : isArmed
                        ? "border border-amber-400/70 bg-amber-400/20 text-amber-200"
                        : "border border-emerald-400 bg-emerald-400 text-slate-950 hover:bg-emerald-300")
                  }
                >
                  {!connected ? "CONNECT DERIV" : isArmed ? "PAUSE MESH" : "ARM MESH"}
                </button>
              </div>
            </div>
          </div>

          <div
            className={
              "mt-3 flex flex-wrap items-center justify-between gap-2 rounded border px-3 py-2 text-[10px] " +
              (isArmed
                ? "border-emerald-400/50 bg-emerald-400/10 text-emerald-200"
                : paused
                  ? "border-amber-400/50 bg-amber-400/10 text-amber-200"
                  : "border-line bg-ink/60 text-muted")
            }
          >
            <p className="min-w-0 break-words font-mono">{phase}</p>
            <span className="font-mono font-semibold uppercase">
              {activeRound ? "STAGE " + activeRound.stage + " LOCKED" : isArmed ? "AUTO · ARMED" : "IDLE / MANUAL"}
            </span>
          </div>
        </header>

        {/* Section 4.2: Mesh Performance Telemetry Strip */}
        <section className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          <div className="min-w-0 rounded-lg border border-line bg-panel/60 px-3 py-2">
            <p className="truncate text-[8px] uppercase tracking-widest text-muted">Total Mesh Shots</p>
            <p className="mt-0.5 font-mono text-base font-semibold text-slate-100">{totalShots}</p>
          </div>

          <div className="min-w-0 rounded-lg border border-emerald-400/35 bg-emerald-400/[0.06] px-3 py-2">
            <p className="truncate text-[8px] uppercase tracking-widest text-emerald-300">
              Match Jackpot Hits (9.09×)
            </p>
            <p className="mt-0.5 font-mono text-base font-bold text-emerald-200">{jackpotHits}</p>
          </div>

          <div className="min-w-0 rounded-lg border border-sky-400/35 bg-sky-400/[0.06] px-3 py-2">
            <p className="truncate text-[8px] uppercase tracking-widest text-sky-300">Cushion Saves</p>
            <p className="mt-0.5 font-mono text-base font-semibold text-sky-200">{cushionSaves}</p>
          </div>

          <div className="min-w-0 rounded-lg border border-line bg-panel/60 px-3 py-2">
            <p className="truncate text-[8px] uppercase tracking-widest text-muted">
              Combined Hit / Save Rate
            </p>
            <p className="mt-0.5 font-mono text-base font-semibold text-slate-100">
              {combinedHitRatePct === null ? "—" : combinedHitRatePct.toFixed(1) + "%"}
            </p>
          </div>

          <div className="min-w-0 rounded-lg border border-line bg-panel/60 px-3 py-2">
            <p className="truncate text-[8px] uppercase tracking-widest text-muted">Session Net P&amp;L</p>
            <p className={"mt-0.5 font-mono text-base font-bold " + (pnl >= 0 ? "text-emerald-300" : "text-danger")}>
              {(pnl >= 0 ? "+$" : "-$") + Math.abs(pnl).toFixed(2)}
            </p>
          </div>

          <div className="min-w-0 rounded-lg border border-line bg-panel/60 px-3 py-2">
            <p className="truncate text-[8px] uppercase tracking-widest text-muted">SL / TP Headroom</p>
            <p className="mt-0.5 truncate font-mono text-xs font-semibold text-slate-200">
              -${slHeadroom.toFixed(2)} / +${tpHeadroom.toFixed(2)}
            </p>
          </div>
        </section>

        {/* Live 10-Digit Coverage Matrix & Pre-Fire Payoff Strip */}
        <DigitCoverageMatrix
          symbol={activeDisplaySymbol}
          spotText={spotFormatted}
          profile={focusedFeed.profile}
          plan={previewPlan}
          droughtThreshold={droughtThreshold}
          activeStageLabel={
            activeRound
              ? "LIVE STAGE " + activeRound.stage + (activeRound.transitioningStep2 ? " → ROLLING HOUSE MONEY" : "")
              : null
          }
        />

        <div className="grid min-w-0 gap-3 sm:gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
          <div className="min-w-0 space-y-3 sm:space-y-4">
            {/* 5-Feed 1HZ* Scanner Cards (Mobile-Safe Responsive Grid) */}
            <section className="min-w-0 rounded-lg border border-line bg-panel/60 p-3">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold tracking-tight text-slate-100">
                    5-Feed 1HZ* Multi-Symbol Drought &amp; Node Scanner
                  </h2>
                  <p className="text-[10px] text-muted">
                    Staggered {MESH_STAGGER_MS}ms init. Four Stage-1 misses cool that symbol for six settled rounds; AUTO rotates to other eligible feeds.
                  </p>
                </div>
                <span className="rounded-full border border-line px-2 py-0.5 font-mono text-[9px] text-muted">
                  {feeds.filter((f) => f.profile.ready).length}/5 warm
                </span>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
                {feeds.map((f) => {
                  const isFocused = activeDisplaySymbol === f.symbol;
                  const [d1, d2, d3] = f.profile.top3DroughtDigits;
                  const cooldownRounds = meshSymbolCooldownRemaining(symbolRoundLedger, f.symbol);
                  const isCoolingSymbol = cooldownRounds > 0;
                  const meetsGate = f.profile.ready && f.profile.maxDrought >= droughtThreshold;
                  return (
                    <div
                      key={f.symbol}
                      onClick={() => setFocusedSymbol(f.symbol)}
                      className={
                        "cursor-pointer rounded-md border p-2.5 transition " +
                        (isFocused
                          ? "border-emerald-400/70 bg-emerald-400/10"
                          : "border-line bg-ink/50 hover:bg-ink/80")
                      }
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-mono text-xs font-bold text-slate-100">{f.symbol}</span>
                        <span
                          className={
                            "rounded px-1.5 py-0.5 font-mono text-[8px] font-semibold " +
                            (isCoolingSymbol
                              ? "bg-rose-400/20 text-rose-300"
                              : meetsGate
                                ? "bg-emerald-400/20 text-emerald-300"
                                : "bg-slate-800 text-muted")
                          }
                        >
                          {isCoolingSymbol
                            ? "COOLDOWN " + cooldownRounds + "r"
                            : f.profile.ready
                              ? "MAX " + f.profile.maxDrought + "t"
                              : f.profile.totalTicks + "/25t"}
                        </span>
                      </div>

                      <p className="mt-1 font-mono text-[11px] text-slate-300">
                        {f.spot === null ? "—" : formatQuote(f.spot, f.decimals)}
                      </p>

                      <p className="mt-1 truncate font-mono text-[9px] text-muted">
                        Top 3: [{d1}]:{f.profile.droughts[d1]}t · [{d2}]:{f.profile.droughts[d2]}t · [{d3}]:
                        {f.profile.droughts[d3]}t
                      </p>

                      {f.error ? (
                        <p className="mt-1 truncate text-[8px] text-danger" title={f.error}>
                          {f.error}
                        </p>
                      ) : null}

                      <button
                        type="button"
                        disabled={!connected || busy || cooling || paused || !f.profile.ready || isCoolingSymbol}
                        onClick={(e) => {
                          e.stopPropagation();
                          triggerManualShot(f.symbol);
                        }}
                        className="mt-2 w-full rounded border border-emerald-400/40 bg-emerald-400/10 py-1 text-[9px] font-semibold text-emerald-200 hover:bg-emerald-400/20 disabled:opacity-35"
                      >
                        Shot {f.symbol}
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Active Multi-Leg Settlement Lock Monitor */}
            {activeRound ? (
              <section className="min-w-0 rounded-lg border border-emerald-400/50 bg-emerald-400/[0.06] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-xs font-bold uppercase tracking-widest text-emerald-200">
                    Active Atomic Settlement Lock · {activeRound.symbol} (Stage {activeRound.stage})
                  </h2>
                  <span className="font-mono text-[10px] text-emerald-300">
                    Open IDs: {activeMeshIdsRef.current.size}
                  </span>
                </div>
                <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                  {[...activeRound.step1Legs, ...activeRound.step2Legs].map((leg) => (
                    <div
                      key={leg.contractId}
                      className="flex items-center justify-between rounded border border-line bg-ink/80 px-2.5 py-1.5 font-mono text-[10px]"
                    >
                      <span className="truncate text-slate-200">
                        {leg.stage === 2 ? "[S2] " : "[S1] "}
                        {leg.label} (${leg.buyPrice.toFixed(2)})
                      </span>
                      <span className={leg.isSold ? (leg.collected > 0 ? "text-emerald-300" : "text-muted") : "text-amber-200"}>
                        {leg.isSold ? "+$" + leg.collected.toFixed(2) : "OPEN"}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            {/* Settled Mesh Audit Table & 1-Click CSV Export */}
            <section className="min-w-0 rounded-lg border border-line bg-panel/60">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2.5">
                <div>
                  <h2 className="text-sm font-semibold tracking-tight text-slate-100">
                    Settled Mesh Sequence Ledger
                  </h2>
                  <p className="text-[10px] text-muted">
                    Exact net P&amp;L summed from Deriv&apos;s settled proposal_open_contract payouts.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={exportCsv}
                  disabled={audit.length === 0}
                  className="rounded border border-line px-2.5 py-1 text-[9px] font-semibold text-slate-200 hover:bg-ink disabled:opacity-40"
                >
                  Export CSV
                </button>
              </div>

              <div className="overflow-x-auto p-2">
                <table className="w-full min-w-[720px] border-separate border-spacing-y-1 text-left text-[10px]">
                  <thead className="text-[8px] uppercase tracking-widest text-muted">
                    <tr>
                      <th className="px-2 py-1">Time</th>
                      <th className="px-2 py-1">Mesh Mode</th>
                      <th className="px-2 py-1">Symbol</th>
                      <th className="px-2 py-1">Active Mesh Legs</th>
                      <th className="px-2 py-1">Digit</th>
                      <th className="px-2 py-1">Outcome</th>
                      <th className="px-2 py-1">Risk</th>
                      <th className="px-2 py-1 text-right">Net P&amp;L</th>
                    </tr>
                  </thead>
                  <tbody>
                    {audit.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="rounded border border-dashed border-line px-3 py-5 text-center text-muted">
                          No settled mesh rounds yet. Tap ARM MESH or FIRE 1× MESH to execute.
                        </td>
                      </tr>
                    ) : (
                      audit.map((r) => (
                        <tr key={r.id} className="bg-ink/40">
                          <td className="rounded-l border-y border-l border-line px-2 py-1.5 font-mono text-[9px] text-muted">
                            {new Date(r.timestamp).toLocaleTimeString()}
                          </td>
                          <td className="border-y border-line px-2 py-1.5 font-medium text-slate-200">
                            {r.modeName}
                          </td>
                          <td className="border-y border-line px-2 py-1.5 font-mono text-slate-100">{r.symbol}</td>
                          <td className="max-w-[240px] truncate border-y border-line px-2 py-1.5 font-mono text-[9px] text-slate-300" title={r.legsSummary}>
                            {r.legsSummary}
                          </td>
                          <td className="border-y border-line px-2 py-1.5 font-mono font-bold text-slate-100">
                            {r.settledDigit === null ? "—" : r.settledDigit}
                          </td>
                          <td className="border-y border-line px-2 py-1.5">
                            <span
                              className={
                                "rounded border px-1.5 py-0.5 text-[8px] font-semibold " +
                                (r.jackpotHits > 0
                                  ? "border-emerald-400/50 bg-emerald-400/15 text-emerald-200"
                                  : r.netRoundPnl >= 0
                                    ? "border-sky-400/40 bg-sky-400/10 text-sky-200"
                                    : "border-line bg-ink text-muted")
                              }
                            >
                              {MESH_OUTCOME_LABEL[r.outcome]}
                            </span>
                          </td>
                          <td className="border-y border-line px-2 py-1.5 font-mono text-slate-300">
                            ${r.totalOutlay.toFixed(2)}
                          </td>
                          <td
                            className={
                              "rounded-r border-y border-r border-line px-2 py-1.5 text-right font-mono font-bold " +
                              (r.netRoundPnl >= 0 ? "text-emerald-300" : "text-danger")
                            }
                          >
                            {(r.netRoundPnl >= 0 ? "+$" : "-$") + Math.abs(r.netRoundPnl).toFixed(2)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>

          {/* Right Control Deck: Architecture Mode Selector & Risk Guardrails */}
          <aside className="min-w-0 space-y-3 sm:space-y-4">
            <section className="rounded-lg border border-line bg-panel/60 p-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold tracking-tight text-slate-100">Mesh Architecture</h2>
                <button
                  type="button"
                  onClick={resetSession}
                  disabled={busy}
                  className="rounded border border-line px-2 py-0.5 text-[9px] text-muted hover:text-slate-100 disabled:opacity-40"
                >
                  Reset Ledger
                </button>
              </div>

              <div className="mt-3 space-y-3">
                <label className="block text-[10px] text-muted">
                  DIGITMATCH Architecture Mode
                  <select
                    value={meshMode}
                    disabled={busy}
                    onChange={(e) => {
                      const next = e.target.value as MeshModeId;
                      setMeshMode(next);
                      meshModeRef.current = next;
                    }}
                    className="mt-1 w-full rounded border border-line bg-ink px-2 py-2 font-mono text-[11px] text-slate-100"
                  >
                    {MESH_MODE_CATALOG.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.shortName} ({m.blendedVigPct}% vig)
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block text-[10px] text-muted">
                  Feed Routing Target
                  <select
                    value={symbolSelection}
                    disabled={busy}
                    onChange={(e) => {
                      const next = e.target.value as SymbolSelection;
                      setSymbolSelection(next);
                      symbolSelectionRef.current = next;
                      if (next !== "AUTO") setFocusedSymbol(next);
                    }}
                    className="mt-1 w-full rounded border border-line bg-ink px-2 py-1.5 font-mono text-xs text-slate-100"
                  >
                    <option value="AUTO">AUTO · Hottest 1HZ* Drought Feed</option>
                    {MESH_1HZ_SYMBOLS.map((s) => (
                      <option key={s} value={s}>
                        Pin {s}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="grid grid-cols-2 gap-2">
                  <label className="text-[10px] text-muted">
                    Node Base Stake ($)
                    <input
                      type="number"
                      min={MIN_STAKE}
                      max={0.7}
                      step={0.05}
                      value={baseStake}
                      disabled={busy}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (Number.isFinite(v)) setBaseStake(v);
                      }}
                      onBlur={() => setBaseStake(clamp(baseStake, MIN_STAKE, 0.7))}
                      className="mt-1 w-full rounded border border-line bg-ink px-2 py-1.5 font-mono text-xs text-slate-100"
                    />
                  </label>

                  <label className="text-[10px] text-muted">
                    Min Drought Gate (ticks)
                    <input
                      type="number"
                      min={0}
                      max={45}
                      step={1}
                      value={droughtThreshold}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (Number.isFinite(v)) setDroughtThreshold(v);
                      }}
                      className="mt-1 w-full rounded border border-line bg-ink px-2 py-1.5 font-mono text-xs text-slate-100"
                    />
                  </label>
                </div>

                <label className="flex items-center justify-between rounded border border-line bg-ink/50 px-2.5 py-2 text-[10px] text-slate-200">
                  <span>House-Profit Scaling Only (≥+$1.05)</span>
                  <input
                    type="checkbox"
                    checked={profitScaling}
                    onChange={(e) => setProfitScaling(e.target.checked)}
                    className="h-3.5 w-3.5 accent-emerald-400"
                  />
                </label>

                <div className="grid grid-cols-2 gap-2 border-t border-line pt-3">
                  <label className="text-[10px] text-muted">
                    Stop Loss (USD)
                    <input
                      type="number"
                      min={0.35}
                      step={0.35}
                      value={stopLoss}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (Number.isFinite(v)) setStopLoss(v);
                      }}
                      className="mt-1 w-full rounded border border-line bg-ink px-2 py-1.5 font-mono text-xs text-slate-100"
                    />
                  </label>
                  <label className="text-[10px] text-muted">
                    Take Profit (USD)
                    <input
                      type="number"
                      min={0.35}
                      step={0.35}
                      value={takeProfit}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (Number.isFinite(v)) setTakeProfit(v);
                      }}
                      className="mt-1 w-full rounded border border-line bg-ink px-2 py-1.5 font-mono text-xs text-slate-100"
                    />
                  </label>
                </div>
              </div>
            </section>

            {/* Mathematical Proof & Mode Reference Card */}
            <section className="rounded-lg border border-line bg-panel/60 p-3 text-[10px] text-muted">
              <h3 className="text-xs font-semibold text-slate-100">Active Blueprint Breakdown</h3>
              <ul className="mt-2 space-y-1.5 font-mono text-[10px]">
                {previewPlan.step1Legs.map((leg, i) => (
                  <li key={"s1-" + i} className="flex justify-between text-slate-200">
                    <span>{previewPlan.isTwoStep ? "Step 1: " : "Leg " + (i + 1) + ": "}{leg.label}</span>
                    <span>${leg.stake.toFixed(2)} → ~${leg.estimatedPayout.toFixed(2)}</span>
                  </li>
                ))}
                {previewPlan.step2PreviewLegs.map((leg, i) => (
                  <li key={"s2-" + i} className="flex justify-between text-emerald-300">
                    <span>Step 2 (House $): {leg.label}</span>
                    <span>${leg.stake.toFixed(2)} → ~${leg.estimatedPayout.toFixed(2)}</span>
                  </li>
                ))}
              </ul>
              {meshMode === "quantum_cascade" && previewPlan.step2PreviewLegs.length === 0 ? (
                <p className="mt-2 text-amber-200">
                  Step 2 stays unspent: 75% of the estimated payout does not cover both contract minimums.
                </p>
              ) : null}
              <p className="mt-2.5 border-t border-line pt-2 leading-relaxed">
                Principal Shield holds Stage-1 at <span className="font-mono text-slate-200">$0.35</span> until
                session P&amp;L is at least $2.50 and the immediately prior round is profitable; any losing round
                restores the $0.35 base. Four Cascade misses cool that symbol for six settled rounds.
              </p>
            </section>
          </aside>
        </div>
      </div>

      <Modal
        open={confirmIntent !== null}
        title="Confirm real-money DIGITMATCH Mesh execution"
        onClose={() => {
          setConfirmIntent(null);
          setConfirmChecked(false);
        }}
      >
        <div className="mt-3 space-y-3 text-xs text-slate-300">
          <p className="rounded border border-danger/40 bg-danger/10 p-2.5 text-danger">
            You are arming real-money multi-leg digit execution on account <span className="font-mono">{accountId}</span>.
          </p>
          <label className="flex items-start gap-2 rounded border border-line bg-ink/50 p-2.5 text-[11px]">
            <input
              type="checkbox"
              checked={confirmChecked}
              onChange={(e) => setConfirmChecked(e.target.checked)}
              className="mt-0.5 accent-red-400"
            />
            <span>
              I understand synthetic index digits are memoryless PRNG streams and house vig applies on all legs.
            </span>
          </label>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setConfirmIntent(null)}
              className="rounded border border-line px-3 py-1.5 text-[11px] text-muted"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!confirmChecked}
              onClick={confirmRealExecution}
              className="rounded bg-danger px-3 py-1.5 text-[11px] font-semibold text-ink disabled:opacity-40"
            >
              Confirm Real Money
            </button>
          </div>
        </div>
      </Modal>

      <SessionAdvisorModal
        open={advisor !== null}
        state={advisor}
        currency={currencyCode}
        onDismiss={() => setAdvisor(null)}
        onReset={resetSession}
      />
    </div>
  );
}
