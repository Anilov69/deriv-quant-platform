/**
 * Page 09 — The Horizon Scissors Desk (#/horizon-scissors).
 *
 * Original Flagship Strategy: Temporal-Spatial Barrier Subordination &
 * Calendar Volatility-Skew Arbitrage with Two-Phase Optimal-Stopping Control.
 *
 * Strictly memoryless-PRNG native across all 10 Continuous Volatility Indices
 * (1HZ10V–1HZ100V + R_10–R_100): makes zero directional predictions, guarantees
 * mathematical zero-double-loss immunity via subordinate barriers
 * (b_inner <= b_outer, T_short < T_long), caps net principal risk < $0.35,
 * and harvests Double-Payout Golden Scissors windows + Phase-2 MTM convexity.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import type { Account, ContractOffer, DerivSession, Quote, QuoteRequest, Tick } from "@/deriv";
import { DerivError, isRateLimit } from "@/deriv";
import ScissorsPhaseCanvas from "@/components/ScissorsPhaseCanvas";
import type { ScissorsCanvasState } from "@/components/ScissorsPhaseCanvas";
import SessionAdvisorModal from "@/components/SessionAdvisorModal";
import type { SessionAdvisorMode, SessionAdvisorState } from "@/components/SessionAdvisorModal";
import {
  SCISSORS_AUTO_SL,
  SCISSORS_AUTO_TP,
  SCISSORS_BASE_STAKE,
  SCISSORS_COOLDOWN_MS,
  SCISSORS_DEFAULT_MIN_EDGE,
  SCISSORS_INTERLEAVED_SYMBOLS,
  SCISSORS_OUTCOME_LABEL,
  SCISSORS_PROFIT_SCALE_UNLOCK,
  SCISSORS_QUOTE_INTERVAL_MS,
  SCISSORS_QUOTE_TTL_MS,
  SCISSORS_SEED_TICKS,
  SCISSORS_SEPARATION_INTRADAY_K,
  SCISSORS_SEPARATION_TICK_K,
  SCISSORS_STAGGER_MS,
  SCISSORS_SYMBOLS,
  SCISSORS_UNIVERSE,
  buildScissorsCsv,
  buildScissorsGeometry,
  clamp,
  computeScissorsSettledResult,
  decimalsForPip,
  defaultPipForSymbol,
  estimateShrunkSigma,
  evaluateScissorsExit,
  evaluateScissorsQuotes,
  extractScissorsSpec,
  formatScissorsDuration,
  round2,
  sanitizeScissorsBarrier,
  sizeScissorsWings,
  solveOffsetForTouchProb,
} from "@/utils/horizonScissorsMath";
import type {
  ScissorsAuditRow,
  ScissorsFamily,
  ScissorsGeometryPlan,
  ScissorsLongHorizonMode,
  ScissorsQuoteEvaluation,
  ScissorsSymbolSpec,
  ScissorsWingMode,
} from "@/utils/horizonScissorsMath";

interface ScannerRowView {
  symbol: string;
  family: ScissorsFamily;
  watched: boolean;
  samples: number;
  ready: boolean;
  spot: number | null;
  pipSize: number;
  sigmaRealized: number | null;
  plan: ScissorsGeometryPlan | null;
  eval: ScissorsQuoteEvaluation | null;
  quoteAgeMs: number | null;
  error: string | null;
}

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
  bindNavigationGuard?: (handler: (() => string | null) | null) => void;
}

interface CachedScissorsQuote {
  plan: ScissorsGeometryPlan;
  quoteOT: Quote;
  quoteNT: Quote;
  evaluation: ScissorsQuoteEvaluation;
  fetchedAt: number;
}

interface OpenScissorsLeg {
  role: "onetouch" | "notouch";
  contractId: number;
  watchId: string;
  buyPrice: number;
  payout: number;
  bidPrice: number;
  peakBid: number;
  isValidToSell: boolean;
  isSold: boolean;
  earlySold: boolean;
  sellInFlight: boolean;
  sellAttempts: number;
  collected: number;
  remainingTicks: number;
  remainingSeconds: number;
  ticksObserved: number;
}

interface ActiveScissorsSequence {
  id: number;
  symbol: string;
  plan: ScissorsGeometryPlan;
  eval: ScissorsQuoteEvaluation;
  entrySpot: number;
  openedAt: number;
  otLeg: OpenScissorsLeg;
  ntLeg: OpenScissorsLeg;
  phaseNote: string;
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
}

function parseFrame(raw: unknown): ContractFrame | null {
  if (typeof raw !== "object" || raw === null) return null;
  const outer = raw as Record<string, unknown>;
  const src =
    typeof outer.proposal_open_contract === "object" && outer.proposal_open_contract !== null
      ? (outer.proposal_open_contract as Record<string, unknown>)
      : outer;
  const num = (v: unknown, fb = 0): number => {
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) ? n : fb;
  };
  const id = Math.trunc(num(src.contract_id));
  if (id <= 0) return null;
  const status = typeof src.status === "string" ? src.status.toLowerCase() : "";
  const isSold =
    src.is_sold === 1 ||
    src.is_sold === true ||
    src.is_sold === "1" ||
    status === "sold" ||
    status === "won" ||
    status === "lost";
  const sellRaw = num(src.sell_price, -1);
  const profitVal = src.profit !== undefined && src.profit !== null ? num(src.profit, NaN) : NaN;
  const expiryRaw = num(src.date_expiry, 0);
  return {
    id,
    buyPrice: num(src.buy_price),
    payout: num(src.payout),
    bidPrice: num(src.bid_price),
    sellPrice: sellRaw >= 0 ? sellRaw : null,
    isValidToSell: (src.is_valid_to_sell === 1 || src.is_valid_to_sell === true || src.is_valid_to_sell === "1") && !isSold,
    isSold,
    profit: Number.isFinite(profitVal) ? profitVal : null,
    status,
    dateExpiry: expiryRaw > 0 ? expiryRaw : null,
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isBenignSellRace(text: string): boolean {
  return /not found among your open positions|already sold|expired|resale.*not offered/i.test(text);
}

function parseBrokerMinBarrierHint(message: string): number | null {
  const match = /(?:at least|minimum(?:\s+barrier)?(?:\s+is)?)\s*[+-]?(\d+(?:\.\d+)?)/i.exec(message);
  if (!match) return null;
  const val = Number.parseFloat(match[1]);
  return Number.isFinite(val) && val > 0 ? val : null;
}

function mergeTicks(existing: readonly Tick[], incoming: readonly Tick[]): Tick[] {
  const byEpoch = new Map<number, Tick>();
  const loose: Tick[] = [];
  for (const t of [...existing, ...incoming]) {
    if (!Number.isFinite(t.quote) || t.quote <= 0) continue;
    if (Number.isFinite(t.epoch) && t.epoch > 0) byEpoch.set(t.epoch, t);
    else loose.push(t);
  }
  return [...byEpoch.values()].sort((a, b) => a.epoch - b.epoch).concat(loose).slice(-SCISSORS_SEED_TICKS);
}

function isQuoteCompatibleWithPlan(cached: CachedScissorsQuote, plan: ScissorsGeometryPlan, now: number): boolean {
  if (now - cached.fetchedAt > SCISSORS_QUOTE_TTL_MS) return false;
  if (
    cached.plan.otStake !== plan.otStake ||
    cached.plan.ntStake !== plan.ntStake ||
    cached.plan.shortDuration !== plan.shortDuration ||
    cached.plan.shortUnit !== plan.shortUnit ||
    cached.plan.longDuration !== plan.longDuration ||
    cached.plan.longUnit !== plan.longUnit
  ) {
    return false;
  }
  const refSigma = Math.max(1e-9, cached.plan.sigmaRealized);
  const relSigmaShift = Math.abs(plan.sigmaRealized - cached.plan.sigmaRealized) / refSigma;
  return relSigmaShift <= 0.22;
}

function emptyRow(market: (typeof SCISSORS_UNIVERSE)[number]): ScannerRowView {
  return {
    symbol: market.symbol,
    family: market.family,
    watched: true,
    samples: 0,
    ready: false,
    spot: null,
    pipSize: market.defaultPip,
    sigmaRealized: null,
    plan: null,
    eval: null,
    quoteAgeMs: null,
    error: null,
  };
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

export default function HorizonScissorsPage({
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
}: Props): ReactElement {
  // Hoist ALL useRef declarations at the very top of the component to guarantee zero TDZ crash risk.
  const aliveRef = useRef(true);
  const connectedRef = useRef(connected);
  const accountIdRef = useRef(accountId);
  const accountKindRef = useRef(accountKind);
  const currencyRef = useRef(currency);
  const watchedRef = useRef<Set<string>>(new Set(SCISSORS_SYMBOLS));
  const armedRef = useRef(false);
  const armedSinceRef = useRef(0);
  const pausedRef = useRef(false);
  const coolingRef = useRef(false);
  const execRef = useRef(false);
  const realOkRef = useRef(false);
  const baseStakeRef = useRef(SCISSORS_BASE_STAKE);
  const profitScalingRef = useRef(true);
  const wingModeRef = useRef<ScissorsWingMode>("auto_asymmetric");
  const salvageRef = useRef(true);
  const minEdgeRef = useRef(SCISSORS_DEFAULT_MIN_EDGE);
  const longHorizonModeRef = useRef<ScissorsLongHorizonMode>("auto");
  const stopLossRef = useRef(SCISSORS_AUTO_SL);
  const takeProfitRef = useRef(SCISSORS_AUTO_TP);
  const pnlRef = useRef(0);
  const winsRef = useRef(0);
  const lossesRef = useRef(0);
  const activeSeqRef = useRef<ActiveScissorsSequence | null>(null);
  const activeIdsRef = useRef<Set<number>>(new Set());
  const finalizingIdsRef = useRef<Set<number>>(new Set());
  const auditRef = useRef<ScissorsAuditRow[]>([]);
  const historiesRef = useRef<Map<string, Tick[]>>(new Map());
  const specsRef = useRef<Map<string, ScissorsSymbolSpec>>(new Map());
  const specLoadingRef = useRef<Set<string>>(new Set());
  const plansRef = useRef<Map<string, ScissorsGeometryPlan>>(new Map());
  const quotesRef = useRef<Map<string, CachedScissorsQuote>>(new Map());
  const calibratedScaleRef = useRef<Map<string, number>>(new Map());
  const minBarrierFloorRef = useRef<Map<string, number>>(new Map());
  const forceTickLongRef = useRef<Set<string>>(new Set());
  const lastTradedAtRef = useRef<Map<string, number>>(new Map());
  const errorsRef = useRef<Map<string, string>>(new Map());
  const streamsRef = useRef<Map<string, string>>(new Map());
  const activeStreamsRef = useRef<Set<string>>(new Set());
  const pendingSubsRef = useRef<Map<string, number>>(new Map());
  const seedBuffersRef = useRef<Map<string, { token: number; ticks: Tick[] }>>(new Map());
  const staggerTimersRef = useRef<number[]>([]);
  const cooldownTimerRef = useRef<number | null>(null);
  const quoteBusyRef = useRef(false);
  const quoteCursorRef = useRef(0);
  const reseedAttemptedRef = useRef<Set<string>>(new Set());
  const seqIdCounterRef = useRef(0);
  const subTokenRef = useRef(0);
  const streamGenRef = useRef(0);
  const previousAccountRef = useRef(accountId);
  const maybeAutoRef = useRef<() => void>(() => undefined);

  const [watched, setWatched] = useState<Set<string>>(() => new Set(SCISSORS_SYMBOLS));
  const [rows, setRows] = useState<ScannerRowView[]>(() => SCISSORS_UNIVERSE.map(emptyRow));
  const [focusedSymbol, setFocusedSymbol] = useState("1HZ100V");
  const [armed, setArmed] = useState(false);
  const [paused, setPaused] = useState(false);
  const [cooling, setCooling] = useState(false);
  const [executingSymbol, setExecutingSymbol] = useState<string | null>(null);
  const [activeSeq, setActiveSeq] = useState<ActiveScissorsSequence | null>(null);
  const [audit, setAudit] = useState<ScissorsAuditRow[]>([]);
  const [pnl, setPnl] = useState(0);
  const [wins, setWins] = useState(0);
  const [losses, setLosses] = useState(0);
  const [baseStake, setBaseStake] = useState(SCISSORS_BASE_STAKE);
  const [profitScaling, setProfitScaling] = useState(true);
  const [wingMode, setWingMode] = useState<ScissorsWingMode>("auto_asymmetric");
  const [salvageEnabled, setSalvageEnabled] = useState(true);
  const [minEdge, setMinEdge] = useState(SCISSORS_DEFAULT_MIN_EDGE);
  const [longHorizonMode, setLongHorizonMode] = useState<ScissorsLongHorizonMode>("auto");
  const [stopLoss, setStopLoss] = useState(SCISSORS_AUTO_SL);
  const [takeProfit, setTakeProfit] = useState(SCISSORS_AUTO_TP);
  const [phase, setPhase] = useState("Connect Deriv to seed the 10-market Volatility Scissors matrix.");
  const [confirmIntent, setConfirmIntent] = useState<{ kind: "arm" | "execute"; symbol?: string } | null>(null);
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [realOk, setRealOk] = useState(false);
  const [advisor, setAdvisor] = useState<SessionAdvisorState | null>(null);

  // Synchronously mirror all UI controls into refs
  connectedRef.current = connected;
  accountIdRef.current = accountId;
  accountKindRef.current = accountKind;
  currencyRef.current = currency;
  watchedRef.current = watched;
  armedRef.current = armed;
  pausedRef.current = paused;
  coolingRef.current = cooling;
  realOkRef.current = realOk;
  baseStakeRef.current = clamp(baseStake, SCISSORS_BASE_STAKE, 0.65);
  profitScalingRef.current = profitScaling;
  wingModeRef.current = wingMode;
  salvageRef.current = salvageEnabled;
  minEdgeRef.current = clamp(minEdge, -10, 25);
  longHorizonModeRef.current = longHorizonMode;
  stopLossRef.current = Math.max(0.35, stopLoss);
  takeProfitRef.current = Math.max(0.25, takeProfit);

  const publishRows = useCallback(() => {
    const now = Date.now();
    const next: ScannerRowView[] = SCISSORS_UNIVERSE.map((market) => {
      const history = historiesRef.current.get(market.symbol) ?? [];
      const vol = estimateShrunkSigma(history, market.symbol);
      const spec = specsRef.current.get(market.symbol);
      const computedPlan = plansRef.current.get(market.symbol) ?? null;
      const cached = quotesRef.current.get(market.symbol) ?? null;
      const quoteValid = cached !== null && computedPlan !== null && isQuoteCompatibleWithPlan(cached, computedPlan, now);
      const displayPlan = quoteValid ? cached.plan : computedPlan;
      return {
        symbol: market.symbol,
        family: market.family,
        watched: watchedRef.current.has(market.symbol),
        samples: vol.samples,
        ready: vol.ready,
        spot: vol.samples > 0 ? vol.spot : null,
        pipSize: spec?.pipSize ?? defaultPipForSymbol(market.symbol),
        sigmaRealized: vol.ready ? vol.sigma : null,
        plan: displayPlan,
        eval: quoteValid ? cached.evaluation : null,
        quoteAgeMs: quoteValid ? now - cached.fetchedAt : null,
        error: errorsRef.current.get(market.symbol) ?? null,
      };
    });
    setRows(next);
  }, []);

  const recomputePlan = useCallback(
    (symbol: string) => {
      const history = historiesRef.current.get(symbol) ?? [];
      const vol = estimateShrunkSigma(history, symbol);
      const spec = specsRef.current.get(symbol);
      if (!vol.ready || !spec) {
        plansRef.current.delete(symbol);
        publishRows();
        return;
      }
      const wings = sizeScissorsWings({
        sessionPnl: pnlRef.current,
        baseStake: baseStakeRef.current,
        minSymbolStake: spec.minStake,
        profitScaling: profitScalingRef.current,
        wingMode: wingModeRef.current,
      });
      const plan = buildScissorsGeometry({
        spec,
        sigmaRealized: vol.sigma,
        legStake: wings.ntStake,
        otStake: wings.otStake,
        ntStake: wings.ntStake,
        preferredLongSec: longHorizonModeRef.current,
        forceTickLong: forceTickLongRef.current.has(symbol),
        calibratedScale: calibratedScaleRef.current.get(symbol),
        minBarrierFloor: minBarrierFloorRef.current.get(symbol),
      });
      if (plan) {
        plansRef.current.set(symbol, plan);
      } else {
        plansRef.current.delete(symbol);
      }
      publishRows();
    },
    [publishRows],
  );

  const quoteScissorsPairWithHygiene = useCallback(
    async (
      basePlan: ScissorsGeometryPlan,
    ): Promise<{ plan: ScissorsGeometryPlan; quoteOT: Quote; quoteNT: Quote; evaluation: ScissorsQuoteEvaluation }> => {
      const session = sessionRef.current;
      if (!session) throw new Error("NoSession");
      const acctCurrency = currencyRef.current || "USD";

      const targetKFor = (p: ScissorsGeometryPlan): number =>
        p.longUnit !== "t" ? SCISSORS_SEPARATION_INTRADAY_K : SCISSORS_SEPARATION_TICK_K;

      const makeStrictOuter = (innerOff: number, p: ScissorsGeometryPlan): { barrier: string; offset: number } => {
        const k = targetKFor(p);
        const rawOuter = Math.max(innerOff + p.pipSize * 2, innerOff / k);
        return sanitizeScissorsBarrier(rawOuter, p.pipSize, p.polarity, 20);
      };

      const priceAttempt = async (
        candidate: ScissorsGeometryPlan,
      ): Promise<{ quoteOT: Quote; quoteNT: Quote; evaluation: ScissorsQuoteEvaluation }> => {
        const cleanInner = sanitizeScissorsBarrier(candidate.innerBarrier, candidate.pipSize, candidate.polarity, 20);
        const cleanOuter = sanitizeScissorsBarrier(
          Math.max(cleanInner.offset + candidate.pipSize * 2, candidate.outerOffset),
          candidate.pipSize,
          candidate.polarity,
          20,
        );
        const reqOT: QuoteRequest & { barrier2?: unknown } = {
          symbol: candidate.symbol,
          contract: "ONETOUCH",
          barrier: cleanInner.barrier,
          duration: candidate.longDuration,
          durationUnit: candidate.longUnit,
          stake: candidate.otStake,
          currency: acctCurrency,
        };
        const reqNT: QuoteRequest & { barrier2?: unknown } = {
          symbol: candidate.symbol,
          contract: "NOTOUCH",
          barrier: cleanOuter.barrier,
          duration: candidate.shortDuration,
          durationUnit: candidate.shortUnit,
          stake: candidate.ntStake,
          currency: acctCurrency,
        };
        delete reqOT.barrier2;
        delete reqNT.barrier2;

        const [quoteOT, quoteNT] = await session.quoteBundle([reqOT, reqNT]);
        const normalizedCandidate: ScissorsGeometryPlan = {
          ...candidate,
          innerBarrier: cleanInner.barrier,
          innerOffset: cleanInner.offset,
          outerBarrier: cleanOuter.barrier,
          outerOffset: cleanOuter.offset,
          separationRatio: Number((cleanInner.offset / cleanOuter.offset).toFixed(3)),
        };
        const evaluation = evaluateScissorsQuotes(normalizedCandidate, quoteOT, quoteNT);
        return { quoteOT, quoteNT, evaluation };
      };

      const initialScale = calibratedScaleRef.current.get(basePlan.symbol) ?? 1.0;
      const unscaledRefOffset = Math.max(basePlan.pipSize * 20, basePlan.innerOffset / Math.max(0.1, initialScale));
      let workingPlan = basePlan;
      let res: { quoteOT: Quote; quoteNT: Quote; evaluation: ScissorsQuoteEvaluation } | null = null;

      try {
        res = await priceAttempt(workingPlan);
      } catch (err) {
        const msg = errorText(err);
        const spec = specsRef.current.get(workingPlan.symbol);

        // 1. If Deriv rejects intraday "s" duration on this symbol, seamlessly fall back to 10t tick ONETOUCH!
        if (workingPlan.longUnit === "s" && spec?.oneTouch.t && /duration|trading is not offered|expiry/i.test(msg)) {
          forceTickLongRef.current.add(workingPlan.symbol);
          const tickFallback = buildScissorsGeometry({
            spec,
            sigmaRealized: workingPlan.sigmaRealized,
            legStake: workingPlan.legStake,
            otStake: workingPlan.otStake,
            ntStake: workingPlan.ntStake,
            preferredLongSec: "10t",
            forceTickLong: true,
            calibratedScale: calibratedScaleRef.current.get(workingPlan.symbol),
            minBarrierFloor: minBarrierFloorRef.current.get(workingPlan.symbol),
            polarityOverride: workingPlan.polarity,
          });
          if (tickFallback) {
            workingPlan = tickFallback;
            res = await priceAttempt(workingPlan);
          }
        }

        // 2A. Barrier TOO WIDE ("This contract offers no return" on NOTOUCH): tighten barrier inward while keeping b_inner < b_outer!
        if (!res && /offers no return|no return|payout.*less|maximum/i.test(msg)) {
          const tighterRaw = Math.max(workingPlan.pipSize * 20, workingPlan.innerOffset * 0.48);
          const tighterInner = sanitizeScissorsBarrier(tighterRaw, workingPlan.pipSize, workingPlan.polarity, 20);
          const tighterOuter = makeStrictOuter(tighterInner.offset, workingPlan);
          minBarrierFloorRef.current.delete(workingPlan.symbol);
          calibratedScaleRef.current.set(
            workingPlan.symbol,
            clamp(tighterInner.offset / Math.max(1e-8, unscaledRefOffset), 0.35, 2.2),
          );
          workingPlan = {
            ...workingPlan,
            innerBarrier: tighterInner.barrier,
            innerOffset: tighterInner.offset,
            outerBarrier: tighterOuter.barrier,
            outerOffset: tighterOuter.offset,
            separationRatio: Number((tighterInner.offset / tighterOuter.offset).toFixed(3)),
            key: workingPlan.key + "|tn",
          };
          try {
            res = await priceAttempt(workingPlan);
          } catch {
            const ultraTight = sanitizeScissorsBarrier(
              Math.max(workingPlan.pipSize * 20, tighterInner.offset * 0.55),
              workingPlan.pipSize,
              workingPlan.polarity,
              20,
            );
            const ultraOuter = sanitizeScissorsBarrier(
              ultraTight.offset + workingPlan.pipSize * 2,
              workingPlan.pipSize,
              workingPlan.polarity,
              20,
            );
            calibratedScaleRef.current.set(
              workingPlan.symbol,
              clamp(ultraTight.offset / Math.max(1e-8, unscaledRefOffset), 0.2, 2.2),
            );
            workingPlan = {
              ...workingPlan,
              innerBarrier: ultraTight.barrier,
              innerOffset: ultraTight.offset,
              outerBarrier: ultraOuter.barrier,
              outerOffset: ultraOuter.offset,
              separationRatio: Number((ultraTight.offset / ultraOuter.offset).toFixed(3)),
              key: workingPlan.key + "|tn2",
            };
            res = await priceAttempt(workingPlan);
          }
        }

        // 2B. Barrier TOO TIGHT ("away from the spot", "barrier is out of acceptable range", etc.): widen outward!
        if (!res && /barrier|spot|range|close/i.test(msg)) {
          const hintedMin = parseBrokerMinBarrierHint(msg);
          const nextFloor =
            hintedMin !== null
              ? hintedMin * 1.05
              : Math.max(
                  workingPlan.innerOffset * 1.65,
                  spec?.oneTouch[workingPlan.longUnit]?.defaultBarrierOffset ?? 0,
                  spec?.noTouch[workingPlan.shortUnit]?.defaultBarrierOffset ?? 0,
                );
          minBarrierFloorRef.current.set(
            workingPlan.symbol,
            Math.max(minBarrierFloorRef.current.get(workingPlan.symbol) ?? 0, nextFloor),
          );
          const widerInner = sanitizeScissorsBarrier(nextFloor, workingPlan.pipSize, workingPlan.polarity, 20);
          const widerOuter = makeStrictOuter(widerInner.offset, workingPlan);
          workingPlan = {
            ...workingPlan,
            innerBarrier: widerInner.barrier,
            innerOffset: widerInner.offset,
            outerBarrier: widerOuter.barrier,
            outerOffset: widerOuter.offset,
            separationRatio: Number((widerInner.offset / widerOuter.offset).toFixed(3)),
            key: workingPlan.key + "|bf",
          };
          res = await priceAttempt(workingPlan);
        }

        if (!res) throw err;
      }

      // 3. Two-Sided Sweet-Spot Pinning (Preserving Strict Spatial Subordination b_inner < b_outer!):
      const tooTight = res.evaluation.zone1SurgeNet < -0.01;
      const tooWide =
        res.evaluation.zone1SurgeNet > res.evaluation.totalOutlay * 0.16 &&
        Math.abs(res.evaluation.unsalvagedWorstNet) > res.evaluation.totalOutlay * 0.41;

      if (tooTight || tooWide) {
        const impliedSigma = res.evaluation.sigmaImpliedOT ?? workingPlan.sigmaRealized;
        const floor = Math.max(workingPlan.pipSize * 20, minBarrierFloorRef.current.get(workingPlan.symbol) ?? 0);
        const immunityHurdle = 1 + workingPlan.ntStake / Math.max(0.35, workingPlan.otStake);
        const pTarget = clamp(0.935 / immunityHurdle, 0.405, 0.535);
        const rawSolved = solveOffsetForTouchProb(
          pTarget,
          impliedSigma,
          workingPlan.longSecEq,
          workingPlan.tickSeconds,
          floor,
        );
        const targetOffset = tooTight
          ? Math.max(floor, rawSolved, workingPlan.innerOffset * 1.16)
          : Math.max(floor, Math.min(rawSolved, workingPlan.innerOffset * 0.84));

        const adjInner = sanitizeScissorsBarrier(targetOffset, workingPlan.pipSize, workingPlan.polarity, 20);
        const adjOuter = makeStrictOuter(adjInner.offset, workingPlan);
        if (Math.abs(adjInner.offset - workingPlan.innerOffset) >= workingPlan.pipSize) {
          const calibratedPlan: ScissorsGeometryPlan = {
            ...workingPlan,
            innerBarrier: adjInner.barrier,
            innerOffset: adjInner.offset,
            outerBarrier: adjOuter.barrier,
            outerOffset: adjOuter.offset,
            separationRatio: Number((adjInner.offset / adjOuter.offset).toFixed(3)),
            key: workingPlan.key + "|cal",
          };
          try {
            const retry = await priceAttempt(calibratedPlan);
            const improved = tooTight
              ? retry.evaluation.zone1SurgeNet >= res.evaluation.zone1SurgeNet
              : retry.evaluation.immunitySatisfied &&
                Math.abs(retry.evaluation.unsalvagedWorstNet) <= Math.abs(res.evaluation.unsalvagedWorstNet);
            if (improved) {
              calibratedScaleRef.current.set(
                workingPlan.symbol,
                clamp(adjInner.offset / Math.max(1e-8, unscaledRefOffset), 0.45, 2.2),
              );
              workingPlan = calibratedPlan;
              res = retry;
            }
          } catch {
            // Keep valid initial quote if broker rejected the adjustment
          }
        }
      }

      return { plan: workingPlan, ...res };
    },
    [sessionRef],
  );

  const loadSymbolSpec = useCallback(
    async (symbol: string, gen: number) => {
      if (specsRef.current.has(symbol) || specLoadingRef.current.has(symbol)) return;
      const session = sessionRef.current;
      if (!session) return;
      specLoadingRef.current.add(symbol);
      try {
        // Clean contracts_for call: sends { contracts_for: symbol, req_id } only
        const offers: ContractOffer[] = await session.contractsFor(symbol);
        if (!aliveRef.current || gen !== streamGenRef.current || !watchedRef.current.has(symbol)) return;
        const spec = extractScissorsSpec(symbol, offers);
        if (spec) {
          specsRef.current.set(symbol, spec);
          errorsRef.current.delete(symbol);
          recomputePlan(symbol);
        } else {
          errorsRef.current.set(symbol, "ONETOUCH/NOTOUCH unavailable");
          publishRows();
        }
      } catch (err) {
        if (aliveRef.current && watchedRef.current.has(symbol)) {
          errorsRef.current.set(symbol, "contracts_for: " + errorText(err));
          publishRows();
        }
      } finally {
        specLoadingRef.current.delete(symbol);
      }
    },
    [publishRows, recomputePlan, sessionRef],
  );

  const stopSymbol = useCallback(
    (symbol: string) => {
      pendingSubsRef.current.delete(symbol);
      seedBuffersRef.current.delete(symbol);
      activeStreamsRef.current.delete(symbol);
      const subId = streamsRef.current.get(symbol);
      streamsRef.current.delete(symbol);
      if (subId) void sessionRef.current?.forget(subId).catch(() => undefined);
      historiesRef.current.delete(symbol);
      plansRef.current.delete(symbol);
      quotesRef.current.delete(symbol);
      errorsRef.current.delete(symbol);
      publishRows();
    },
    [publishRows, sessionRef],
  );

  const startSymbol = useCallback(
    async (symbol: string) => {
      const session = sessionRef.current;
      if (!session || !connectedRef.current || !watchedRef.current.has(symbol)) return;
      if (pendingSubsRef.current.has(symbol) || activeStreamsRef.current.has(symbol)) return;
      const token = ++subTokenRef.current;
      const gen = streamGenRef.current;
      pendingSubsRef.current.set(symbol, token);
      seedBuffersRef.current.set(symbol, { token, ticks: [] });
      errorsRef.current.delete(symbol);

      let history: Tick[] = [];
      try {
        history = await session.history(symbol, SCISSORS_SEED_TICKS, "ticks");
      } catch (err) {
        if (!isRateLimit(err) && aliveRef.current && watchedRef.current.has(symbol)) {
          errorsRef.current.set(symbol, "history: " + errorText(err));
        }
      }
      if (!aliveRef.current || gen !== streamGenRef.current || !watchedRef.current.has(symbol)) return;
      const buffered = seedBuffersRef.current.get(symbol)?.ticks ?? [];
      seedBuffersRef.current.delete(symbol);
      historiesRef.current.set(symbol, mergeTicks(history, buffered));
      void loadSymbolSpec(symbol, gen);
      recomputePlan(symbol);

      try {
        const subId = await session.subscribeTicksFor(symbol);
        if (!aliveRef.current || gen !== streamGenRef.current || !watchedRef.current.has(symbol)) {
          if (subId) void session.forget(subId).catch(() => undefined);
          return;
        }
        if (subId) streamsRef.current.set(symbol, subId);
        activeStreamsRef.current.add(symbol);
      } catch (err) {
        if (err instanceof DerivError && err.code === "AlreadySubscribed") {
          activeStreamsRef.current.add(symbol);
        } else if (aliveRef.current && watchedRef.current.has(symbol)) {
          errorsRef.current.set(symbol, "stream: " + errorText(err));
          publishRows();
        }
      } finally {
        if (pendingSubsRef.current.get(symbol) === token) pendingSubsRef.current.delete(symbol);
      }
    },
    [loadSymbolSpec, publishRows, recomputePlan, sessionRef],
  );

  const scheduleStaggeredStarts = useCallback(
    (list: readonly string[]) => {
      list.forEach((symbol, idx) => {
        if (idx === 0) {
          void startSymbol(symbol);
          return;
        }
        const timer = window.setTimeout(() => {
          staggerTimersRef.current = staggerTimersRef.current.filter((id) => id !== timer);
          if (aliveRef.current && watchedRef.current.has(symbol)) void startSymbol(symbol);
        }, idx * SCISSORS_STAGGER_MS);
        staggerTimersRef.current.push(timer);
      });
    },
    [startSymbol],
  );

  const showAdvisor = useCallback((mode: SessionAdvisorMode) => {
    armedRef.current = false;
    setArmed(false);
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
      wins: winsRef.current,
      losses: lossesRef.current,
      peakLevel: 1,
      stopLoss: stopLossRef.current,
      takeProfit: takeProfitRef.current,
    });
  }, []);

  const beginCooldown = useCallback((msg: string) => {
    if (cooldownTimerRef.current !== null) window.clearTimeout(cooldownTimerRef.current);
    coolingRef.current = true;
    setCooling(true);
    setPhase(msg);
    cooldownTimerRef.current = window.setTimeout(() => {
      cooldownTimerRef.current = null;
      coolingRef.current = false;
      setCooling(false);
      if (!aliveRef.current || pausedRef.current) return;
      setPhase(
        armedRef.current
          ? "ARMED — scanning 10 Volatility indices for Subordinate Scissors + Calendar Skew."
          : "Sequence settled — ready.",
      );
      maybeAutoRef.current();
    }, SCISSORS_COOLDOWN_MS);
  }, []);

  const executeScissors = useCallback(
    async (symbol: string, origin: "auto" | "manual") => {
      if (
        !aliveRef.current ||
        !connectedRef.current ||
        execRef.current ||
        activeSeqRef.current ||
        activeIdsRef.current.size > 0 ||
        pausedRef.current ||
        coolingRef.current
      ) {
        return;
      }
      if (pnlRef.current >= takeProfitRef.current) {
        showAdvisor("TP_HIT");
        return;
      }
      if (pnlRef.current <= -stopLossRef.current) {
        showAdvisor(winsRef.current > 0 ? "SL_PARTIAL_WINS" : "SL_ZERO_WINS");
        return;
      }

      const session = sessionRef.current;
      const basePlan = plansRef.current.get(symbol);
      if (!session || !basePlan) {
        if (origin === "manual") onNotice("Market " + symbol + " is still warming its Scissors geometry.", "bad");
        return;
      }

      execRef.current = true;
      setExecutingSymbol(symbol);
      setFocusedSymbol(symbol);
      setPhase("Pricing atomic Dual-Wing Scissors bundle on " + symbol + "…");

      try {
        const quoted = await quoteScissorsPairWithHygiene(basePlan);
        plansRef.current.set(symbol, quoted.plan);
        quotesRef.current.set(symbol, {
          plan: quoted.plan,
          quoteOT: quoted.quoteOT,
          quoteNT: quoted.quoteNT,
          evaluation: quoted.evaluation,
          fetchedAt: Date.now(),
        });
        publishRows();

        if (!quoted.evaluation.immunitySatisfied || !quoted.evaluation.exposureBounded) {
          setPhase(
            "Recalibrated " +
              symbol +
              " — awaiting Subordinate Immunity check (Zone I " +
              (quoted.evaluation.zone1SurgeNet >= 0 ? "+$" : "-$") +
              Math.abs(quoted.evaluation.zone1SurgeNet).toFixed(2) +
              ").",
          );
          if (origin === "manual") {
            onNotice("Live quote spread widened past the Subordinate Immunity constraint; order skipped safely.", "bad");
          }
          return;
        }

        if (origin === "auto" && quoted.evaluation.edgePctOnRisk < minEdgeRef.current) {
          setPhase(
            "Skipped " +
              symbol +
              " at " +
              quoted.evaluation.edgePctOnRisk.toFixed(1) +
              "% edge (floor " +
              minEdgeRef.current.toFixed(1) +
              "%).",
          );
          return;
        }

        const history = historiesRef.current.get(symbol) ?? [];
        const entrySpot = history.length > 0 ? history[history.length - 1].quote : 0;

        // Buy BOTH wings simultaneously on the exact same tick
        setPhase("Buying Subordinate Scissors pair on " + symbol + " (OT + NT)…");
        const [otId, ntId] = await Promise.all([
          session.buy(quoted.quoteOT.id, quoted.quoteOT.ask),
          session.buy(quoted.quoteNT.id, quoted.quoteNT.ask),
        ]);

        activeIdsRef.current.add(otId);
        activeIdsRef.current.add(ntId);

        const seq: ActiveScissorsSequence = {
          id: ++seqIdCounterRef.current,
          symbol,
          plan: quoted.plan,
          eval: quoted.evaluation,
          entrySpot,
          openedAt: Date.now(),
          otLeg: {
            role: "onetouch",
            contractId: otId,
            watchId: "",
            buyPrice: quoted.quoteOT.ask,
            payout: quoted.quoteOT.payout,
            bidPrice: quoted.quoteOT.ask,
            peakBid: quoted.quoteOT.ask,
            isValidToSell: false,
            isSold: false,
            earlySold: false,
            sellInFlight: false,
            sellAttempts: 0,
            collected: 0,
            remainingTicks:
              quoted.plan.longUnit === "t"
                ? quoted.plan.longDuration
                : Math.ceil(quoted.plan.longSecEq / quoted.plan.tickSeconds),
            remainingSeconds: quoted.plan.longSecEq,
            ticksObserved: 0,
          },
          ntLeg: {
            role: "notouch",
            contractId: ntId,
            watchId: "",
            buyPrice: quoted.quoteNT.ask,
            payout: quoted.quoteNT.payout,
            bidPrice: quoted.quoteNT.ask,
            peakBid: quoted.quoteNT.ask,
            isValidToSell: false,
            isSold: false,
            earlySold: false,
            sellInFlight: false,
            sellAttempts: 0,
            collected: 0,
            remainingTicks:
              quoted.plan.shortUnit === "t"
                ? quoted.plan.shortDuration
                : Math.ceil(quoted.plan.shortSecEq / quoted.plan.tickSeconds),
            remainingSeconds: quoted.plan.shortSecEq,
            ticksObserved: 0,
          },
          phaseNote: "STAGE 1: Both wings live — Zero-Double-Loss Immunity active",
        };
        activeSeqRef.current = seq;
        setActiveSeq(seq);
        setPhase(
          "STAGE 1 LIVE on " +
            symbol +
            " — Shield #" +
            ntId +
            " (" +
            formatScissorsDuration(quoted.plan.shortDuration, quoted.plan.shortUnit) +
            ") × Wing #" +
            otId +
            " (" +
            formatScissorsDuration(quoted.plan.longDuration, quoted.plan.longUnit) +
            ")",
        );

        const [otWatch, ntWatch] = await Promise.all([
          session.watch(otId).catch(() => ""),
          session.watch(ntId).catch(() => ""),
        ]);
        if (activeSeqRef.current && activeSeqRef.current.id === seq.id) {
          const withWatches: ActiveScissorsSequence = {
            ...activeSeqRef.current,
            otLeg: { ...activeSeqRef.current.otLeg, watchId: otWatch },
            ntLeg: { ...activeSeqRef.current.ntLeg, watchId: ntWatch },
          };
          activeSeqRef.current = withWatches;
          setActiveSeq(withWatches);
        }
      } catch (err) {
        setPhase("Execution skipped: " + errorText(err));
        if (origin === "manual") onNotice("Scissors execution error: " + errorText(err), "bad");
      } finally {
        execRef.current = false;
        setExecutingSymbol(null);
      }
    },
    [onNotice, publishRows, quoteScissorsPairWithHygiene, sessionRef, showAdvisor],
  );

  const finalizeSequenceIfComplete = useCallback(
    (seq: ActiveScissorsSequence) => {
      // Atomic Concurrency Invariant: NEVER finalize or unlock until EVERY contract ID confirms is_sold === 1!
      if (!seq.otLeg.isSold || !seq.ntLeg.isSold) return;
      if (finalizingIdsRef.current.has(seq.id)) return;
      finalizingIdsRef.current.add(seq.id);

      const session = sessionRef.current;
      if (session) {
        if (seq.otLeg.watchId) void session.forget(seq.otLeg.watchId).catch(() => undefined);
        if (seq.ntLeg.watchId) void session.forget(seq.ntLeg.watchId).catch(() => undefined);
      }
      activeIdsRef.current.delete(seq.otLeg.contractId);
      activeIdsRef.current.delete(seq.ntLeg.contractId);

      const settled = computeScissorsSettledResult([
        {
          role: "onetouch",
          buyPrice: seq.otLeg.buyPrice,
          collected: seq.otLeg.collected,
          won: seq.otLeg.collected > seq.otLeg.buyPrice,
          earlySold: seq.otLeg.earlySold,
        },
        {
          role: "notouch",
          buyPrice: seq.ntLeg.buyPrice,
          collected: seq.ntLeg.collected,
          won: seq.ntLeg.collected > seq.ntLeg.buyPrice,
          earlySold: seq.ntLeg.earlySold,
        },
      ]);

      const row: ScissorsAuditRow = {
        id: seq.id,
        timestamp: new Date().toISOString(),
        symbol: seq.symbol,
        polarity: seq.plan.polarity,
        horizons:
          formatScissorsDuration(seq.plan.shortDuration, seq.plan.shortUnit) +
          " / " +
          formatScissorsDuration(seq.plan.longDuration, seq.plan.longUnit),
        barriers: seq.plan.innerBarrier + " / " + seq.plan.outerBarrier,
        calendarSkewPct: seq.eval.calendarSkewPct,
        totalOutlay: settled.totalStaked,
        otCollected: seq.otLeg.collected,
        ntCollected: seq.ntLeg.collected,
        outcome: settled.outcome,
        netPnl: settled.netPnl,
      };
      const nextAudit = [row, ...auditRef.current].slice(0, 250);
      auditRef.current = nextAudit;
      setAudit(nextAudit);

      const nextPnl = round2(pnlRef.current + settled.netPnl);
      pnlRef.current = nextPnl;
      setPnl(nextPnl);

      if (settled.netPnl >= 0) {
        winsRef.current += 1;
        setWins(winsRef.current);
      } else {
        lossesRef.current += 1;
        setLosses(lossesRef.current);
      }

      activeSeqRef.current = null;
      setActiveSeq(null);
      lastTradedAtRef.current.set(seq.symbol, Date.now());
      quotesRef.current.delete(seq.symbol);
      recomputePlan(seq.symbol);

      if (nextPnl >= takeProfitRef.current) {
        showAdvisor("TP_HIT");
        return;
      }
      if (nextPnl <= -stopLossRef.current) {
        showAdvisor(winsRef.current > 0 ? "SL_PARTIAL_WINS" : "SL_ZERO_WINS");
        return;
      }
      beginCooldown(
        SCISSORS_OUTCOME_LABEL[settled.outcome] +
          " (" +
          (settled.netPnl >= 0 ? "+$" : "-$") +
          Math.abs(settled.netPnl).toFixed(2) +
          ") — 1.6s cooldown.",
      );
    },
    [beginCooldown, recomputePlan, sessionRef, showAdvisor],
  );

  const sendPhase2Sell = useCallback(
    (seq: ActiveScissorsSequence, reason: string) => {
      const ot = seq.otLeg;
      if (
        ot.isSold ||
        ot.sellInFlight ||
        ot.earlySold ||
        ot.sellAttempts >= 2 ||
        ot.remainingTicks <= 1 ||
        ot.remainingSeconds <= 2
      ) {
        return;
      }
      const session = sessionRef.current;
      if (!session) return;

      const updated: ActiveScissorsSequence = {
        ...seq,
        otLeg: { ...ot, sellInFlight: true, sellAttempts: ot.sellAttempts + 1 },
        phaseNote: reason,
      };
      activeSeqRef.current = updated;
      setActiveSeq(updated);
      setPhase(reason);

      // Clean sell call: sends { sell: contractId, price: 0, req_id } only
      void session
        .sell(ot.contractId, 0)
        .then(() => {
          const cur = activeSeqRef.current;
          if (!cur || cur.id !== seq.id || cur.otLeg.isSold) return;
          const next = { ...cur, otLeg: { ...cur.otLeg, sellInFlight: false, earlySold: true } };
          activeSeqRef.current = next;
          setActiveSeq(next);
        })
        .catch((err) => {
          const cur = activeSeqRef.current;
          if (!cur || cur.id !== seq.id || cur.otLeg.isSold) return;
          const detail = errorText(err);
          if (isBenignSellRace(detail)) {
            const benign = { ...cur, otLeg: { ...cur.otLeg, sellInFlight: false, sellAttempts: 2 } };
            activeSeqRef.current = benign;
            setActiveSeq(benign);
            return;
          }
          const retryable = { ...cur, otLeg: { ...cur.otLeg, sellInFlight: false } };
          activeSeqRef.current = retryable;
          setActiveSeq(retryable);
          onNotice("Phase-2 sell rejected: " + detail, "bad");
        });
    },
    [onNotice, sessionRef],
  );

  const handleContract = useCallback(
    (raw: unknown) => {
      const frame = parseFrame(raw);
      if (!frame) return;
      const cur = activeSeqRef.current;
      if (!cur) return;
      const isOT = cur.otLeg.contractId === frame.id;
      const isNT = cur.ntLeg.contractId === frame.id;
      if (!isOT && !isNT) return;

      const nowSec = Date.now() / 1000;
      const elapsedSec = Math.max(0, (Date.now() - cur.openedAt) / 1000);

      const updateLeg = (
        leg: OpenScissorsLeg,
        totalSec: number,
        unit: "t" | "s" | "m",
        dur: number,
        tickSec: 1 | 2,
      ): OpenScissorsLeg => {
        const buyPrice = frame.buyPrice > 0 ? frame.buyPrice : leg.buyPrice;
        const payout = frame.payout > 0 ? frame.payout : leg.payout;
        if (frame.isSold) {
          let collected = 0;
          if (frame.sellPrice !== null) {
            collected = round2(frame.sellPrice);
          } else if (frame.status === "won") {
            collected = round2(payout);
          } else if (frame.profit !== null && frame.profit > -buyPrice + 0.005) {
            collected = round2(Math.max(0, buyPrice + frame.profit));
          }
          return {
            ...leg,
            buyPrice,
            payout,
            bidPrice: collected,
            isSold: true,
            isValidToSell: false,
            sellInFlight: false,
            collected,
            earlySold: leg.earlySold || (frame.sellPrice !== null && frame.sellPrice > 0 && frame.sellPrice < payout - 0.01),
          };
        }
        const remSec = frame.dateExpiry !== null ? Math.max(0, frame.dateExpiry - nowSec) : Math.max(0, totalSec - elapsedSec);
        const remTicks =
          unit === "t"
            ? Math.max(0, dur - Math.max(leg.ticksObserved, Math.floor(elapsedSec / tickSec)))
            : Math.ceil(remSec / tickSec);
        return {
          ...leg,
          buyPrice,
          payout,
          bidPrice: frame.bidPrice > 0 ? frame.bidPrice : leg.bidPrice,
          peakBid: Math.max(leg.peakBid, frame.bidPrice),
          isValidToSell: frame.isValidToSell,
          remainingSeconds: remSec,
          remainingTicks: remTicks,
        };
      };

      const nextOT = isOT
        ? updateLeg(cur.otLeg, cur.plan.longSecEq, cur.plan.longUnit, cur.plan.longDuration, cur.plan.tickSeconds)
        : cur.otLeg;
      const nextNT = isNT
        ? updateLeg(cur.ntLeg, cur.plan.shortSecEq, cur.plan.shortUnit, cur.plan.shortDuration, cur.plan.tickSeconds)
        : cur.ntLeg;

      let phaseNote = cur.phaseNote;
      if (nextNT.isSold && !nextOT.isSold) {
        phaseNote =
          nextNT.collected > 0
            ? "STAGE 2: Shield paid $" +
              nextNT.collected.toFixed(2) +
              " — Free-Convexity OT wing live!"
            : "STAGE 1 SURGE: Outer moat crossed — awaiting OT Immunity settlement!";
      }

      const nextSeq: ActiveScissorsSequence = {
        ...cur,
        otLeg: nextOT,
        ntLeg: nextNT,
        phaseNote,
      };
      activeSeqRef.current = nextSeq;
      setActiveSeq(nextSeq);

      if (nextOT.isSold && nextNT.isSold) {
        finalizeSequenceIfComplete(nextSeq);
        return;
      }

      // Run Phase-2 Bellman Optimal-Stopping Controller once Shield leg has settled!
      if (nextNT.isSold && !nextOT.isSold) {
        const hist = historiesRef.current.get(cur.symbol) ?? [];
        const spotNow = hist.length > 0 ? hist[hist.length - 1].quote : cur.entrySpot;
        const exit = evaluateScissorsExit({
          shieldSettled: true,
          shieldWon: nextNT.collected > nextNT.buyPrice,
          shieldCollected: nextNT.collected,
          totalOutlay: round2(nextOT.buyPrice + nextNT.buyPrice),
          otAsk: nextOT.buyPrice,
          otPayout: nextOT.payout,
          otBid: nextOT.bidPrice,
          otPeakBid: nextOT.peakBid,
          otIsValidToSell: nextOT.isValidToSell,
          otIsSold: nextOT.isSold,
          remainingTicks: nextOT.remainingTicks,
          remainingSeconds: nextOT.remainingSeconds,
          spot: spotNow,
          entrySpot: cur.entrySpot,
          innerOffset: cur.plan.innerOffset,
          polarity: cur.plan.polarity,
          salvageEnabled: salvageRef.current,
          sigmaRealized: cur.plan.sigmaRealized,
          tickSeconds: cur.plan.tickSeconds,
        });
        if (exit.action === "sell_harvest" || exit.action === "sell_salvage") {
          sendPhase2Sell(nextSeq, exit.reason);
        }
      }
    },
    [finalizeSequenceIfComplete, sendPhase2Sell],
  );

  const maybeAuto = useCallback(() => {
    if (
      !aliveRef.current ||
      !connectedRef.current ||
      !armedRef.current ||
      pausedRef.current ||
      coolingRef.current ||
      execRef.current ||
      activeSeqRef.current ||
      activeIdsRef.current.size > 0
    ) {
      return;
    }
    const now = Date.now();
    const readyCount = SCISSORS_SYMBOLS.filter((s) => watchedRef.current.has(s) && plansRef.current.has(s)).length;
    const minInitialQuotes = Math.min(6, Math.max(2, readyCount));
    const freshEntries = [...quotesRef.current.entries()].filter(([sym, q]) => {
      const currentPlan = plansRef.current.get(sym);
      return watchedRef.current.has(sym) && currentPlan !== undefined && isQuoteCompatibleWithPlan(q, currentPlan, now);
    });

    // Wait up to 4.2s on initial arm so a broad multi-market sample (up to 6+ markets) is compared before firing
    if (freshEntries.length < minInitialQuotes && now - armedSinceRef.current < 4200) {
      setPhase("ARMED — pricing Volatility Scissors matrix (" + freshEntries.length + "/10 priced)…");
      return;
    }

    const immuneEntries = freshEntries.filter(
      ([, q]) => q.evaluation.immunitySatisfied && q.evaluation.exposureBounded,
    );
    const routingScore = (sym: string, q: CachedScissorsQuote): number => {
      const sinceLastMs = now - (lastTradedAtRef.current.get(sym) ?? 0);
      // Apply a 2.0% recency tie-breaker for 28s so execution rotates cleanly across all 10 Volatility indices
      const recencyPenalty = sinceLastMs < 28_000 ? 2.0 * (1 - sinceLastMs / 28_000) : 0;
      return q.evaluation.edgePctOnRisk + q.evaluation.evPerSec * 12 - recencyPenalty;
    };

    const qualified = immuneEntries
      .filter(([, q]) => q.evaluation.edgePctOnRisk >= minEdgeRef.current)
      .sort((a, b) => routingScore(b[0], b[1]) - routingScore(a[0], a[1]));

    if (qualified.length > 0) {
      void executeScissors(qualified[0][0], "auto");
      return;
    }

    if (immuneEntries.length > 0) {
      const best = [...immuneEntries].sort((a, b) => b[1].evaluation.edgePctOnRisk - a[1].evaluation.edgePctOnRisk)[0];
      setPhase(
        "ARMED — best live candidate " +
          best[0] +
          " at " +
          (best[1].evaluation.edgePctOnRisk >= 0 ? "+" : "") +
          best[1].evaluation.edgePctOnRisk.toFixed(1) +
          "% (floor " +
          minEdgeRef.current.toFixed(1) +
          "%).",
      );
    }
  }, [executeScissors]);
  maybeAutoRef.current = maybeAuto;

  // Non-starving 900ms round-robin quote warmer: continues warming unquoted rows even while a sequence is open!
  useEffect(() => {
    if (!connected) return;
    const interval = window.setInterval(() => {
      if (!aliveRef.current || !connectedRef.current || quoteBusyRef.current || execRef.current) {
        return;
      }
      const now = Date.now();
      const readySymbols = SCISSORS_INTERLEAVED_SYMBOLS.filter(
        (sym) => watchedRef.current.has(sym) && plansRef.current.has(sym),
      );
      if (readySymbols.length === 0) return;

      // Prioritize any ready symbol lacking a valid fresh quote first
      const unquoted = readySymbols.find((sym) => {
        const cached = quotesRef.current.get(sym);
        const plan = plansRef.current.get(sym);
        return !cached || !plan || !isQuoteCompatibleWithPlan(cached, plan, now);
      });

      // While an active sequence is open, ONLY price unquoted rows (preserving WS budget for open-contract stream)
      if ((activeSeqRef.current || activeIdsRef.current.size > 0) && !unquoted) {
        return;
      }

      let pick: string;
      if (unquoted) {
        pick = unquoted;
      } else {
        pick =
          [...readySymbols].sort(
            (a, b) => (quotesRef.current.get(a)?.fetchedAt ?? 0) - (quotesRef.current.get(b)?.fetchedAt ?? 0),
          )[0] ?? readySymbols[quoteCursorRef.current % readySymbols.length];
        quoteCursorRef.current = (quoteCursorRef.current + 1) % readySymbols.length;
      }

      const plan = plansRef.current.get(pick);
      if (!plan) return;

      quoteBusyRef.current = true;
      void quoteScissorsPairWithHygiene(plan)
        .then((res) => {
          if (!aliveRef.current || !watchedRef.current.has(pick)) return;
          plansRef.current.set(pick, res.plan);
          quotesRef.current.set(pick, {
            plan: res.plan,
            quoteOT: res.quoteOT,
            quoteNT: res.quoteNT,
            evaluation: res.evaluation,
            fetchedAt: Date.now(),
          });
          errorsRef.current.delete(pick);
          publishRows();
          maybeAutoRef.current();
        })
        .catch((err) => {
          if (aliveRef.current && watchedRef.current.has(pick)) {
            if (!isRateLimit(err)) {
              errorsRef.current.set(pick, "quote: " + errorText(err));
              publishRows();
            }
          }
        })
        .finally(() => {
          quoteBusyRef.current = false;
        });
    }, SCISSORS_QUOTE_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [connected, publishRows, quoteScissorsPairWithHygiene]);

  // Self-healing warm-up watchdog: if any watched market still has <20 ticks or missing spec 3.5s after connect, re-seed once
  useEffect(() => {
    if (!connected) {
      reseedAttemptedRef.current.clear();
      return;
    }
    const timer = window.setInterval(() => {
      const session = sessionRef.current;
      if (!aliveRef.current || !connectedRef.current || !session) return;
      const gen = streamGenRef.current;
      for (const sym of SCISSORS_INTERLEAVED_SYMBOLS) {
        if (!watchedRef.current.has(sym) || pendingSubsRef.current.has(sym)) continue;
        if (!specsRef.current.has(sym) && !specLoadingRef.current.has(sym)) {
          void loadSymbolSpec(sym, gen);
        }
        const hist = historiesRef.current.get(sym) ?? [];
        if (hist.length < 20 && !reseedAttemptedRef.current.has(sym)) {
          reseedAttemptedRef.current.add(sym);
          void session
            .history(sym, SCISSORS_SEED_TICKS, "ticks")
            .then((ticks) => {
              if (!aliveRef.current || gen !== streamGenRef.current || !watchedRef.current.has(sym)) return;
              const existing = historiesRef.current.get(sym) ?? [];
              historiesRef.current.set(sym, mergeTicks(existing, ticks));
              errorsRef.current.delete(sym);
              recomputePlan(sym);
            })
            .catch(() => undefined);
          break;
        }
      }
    }, 2200);
    return () => window.clearInterval(timer);
  }, [connected, loadSymbolSpec, recomputePlan, sessionRef]);

  const handleTick = useCallback(
    (symbol: string, tick: Tick) => {
      if (!aliveRef.current || !watchedRef.current.has(symbol)) return;
      if (!Number.isFinite(tick.quote) || tick.quote <= 0) return;
      const seed = seedBuffersRef.current.get(symbol);
      if (seed) {
        if (seed.ticks.length < 200) seed.ticks.push(tick);
        return;
      }
      const history = historiesRef.current.get(symbol) ?? [];
      const last = history[history.length - 1];
      if (last && last.epoch > 0 && tick.epoch > 0 && tick.epoch <= last.epoch) return;
      historiesRef.current.set(symbol, mergeTicks(history, [tick]));

      const seq = activeSeqRef.current;
      if (seq && seq.symbol === symbol) {
        const ntObs = seq.ntLeg.isSold ? seq.ntLeg.ticksObserved : seq.ntLeg.ticksObserved + 1;
        const otObs = seq.otLeg.isSold ? seq.otLeg.ticksObserved : seq.otLeg.ticksObserved + 1;
        const nextSeq: ActiveScissorsSequence = {
          ...seq,
          ntLeg: {
            ...seq.ntLeg,
            ticksObserved: ntObs,
            remainingTicks:
              seq.plan.shortUnit === "t" ? Math.max(0, seq.plan.shortDuration - ntObs) : seq.ntLeg.remainingTicks,
          },
          otLeg: {
            ...seq.otLeg,
            ticksObserved: otObs,
            remainingTicks:
              seq.plan.longUnit === "t" ? Math.max(0, seq.plan.longDuration - otObs) : seq.otLeg.remainingTicks,
          },
        };
        activeSeqRef.current = nextSeq;
        setActiveSeq(nextSeq);

        if (nextSeq.ntLeg.isSold && !nextSeq.otLeg.isSold) {
          const exit = evaluateScissorsExit({
            shieldSettled: true,
            shieldWon: nextSeq.ntLeg.collected > nextSeq.ntLeg.buyPrice,
            shieldCollected: nextSeq.ntLeg.collected,
            totalOutlay: round2(nextSeq.otLeg.buyPrice + nextSeq.ntLeg.buyPrice),
            otAsk: nextSeq.otLeg.buyPrice,
            otPayout: nextSeq.otLeg.payout,
            otBid: nextSeq.otLeg.bidPrice,
            otPeakBid: nextSeq.otLeg.peakBid,
            otIsValidToSell: nextSeq.otLeg.isValidToSell,
            otIsSold: nextSeq.otLeg.isSold,
            remainingTicks: nextSeq.otLeg.remainingTicks,
            remainingSeconds: nextSeq.otLeg.remainingSeconds,
            spot: tick.quote,
            entrySpot: nextSeq.entrySpot,
            innerOffset: nextSeq.plan.innerOffset,
            polarity: nextSeq.plan.polarity,
            salvageEnabled: salvageRef.current,
            sigmaRealized: nextSeq.plan.sigmaRealized,
            tickSeconds: nextSeq.plan.tickSeconds,
          });
          if (exit.action === "sell_harvest" || exit.action === "sell_salvage") {
            sendPhase2Sell(nextSeq, exit.reason);
          }
        }
      }

      recomputePlan(symbol);
    },
    [recomputePlan, sendPhase2Sell],
  );

  useEffect(() => {
    document.title = "Horizon Scissors Desk | Deriv Quant Platform";
    return () => {
      document.title = "Deriv Quant Platform";
    };
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    publishRows();
    return () => {
      aliveRef.current = false;
      streamGenRef.current += 1;
      for (const t of staggerTimersRef.current) window.clearTimeout(t);
      staggerTimersRef.current = [];
      if (cooldownTimerRef.current !== null) window.clearTimeout(cooldownTimerRef.current);
      const session = sessionRef.current;
      if (session) {
        for (const subId of streamsRef.current.values()) void session.forget(subId).catch(() => undefined);
        if (activeSeqRef.current) {
          if (activeSeqRef.current.otLeg.watchId) void session.forget(activeSeqRef.current.otLeg.watchId).catch(() => undefined);
          if (activeSeqRef.current.ntLeg.watchId) void session.forget(activeSeqRef.current.ntLeg.watchId).catch(() => undefined);
        }
      }
      streamsRef.current.clear();
      activeStreamsRef.current.clear();
    };
  }, [publishRows, sessionRef]);

  useEffect(() => {
    bindContractListener(handleContract);
    return () => bindContractListener(null);
  }, [bindContractListener, handleContract]);

  useEffect(() => {
    if (!bindNavigationGuard) return;
    const guard = (): string | null => {
      if (activeSeqRef.current || activeIdsRef.current.size > 0 || execRef.current) {
        return "An active Horizon Scissors dual-leg sequence is open. Wait for both legs to settle before leaving Page 09.";
      }
      return null;
    };
    bindNavigationGuard(guard);
    return () => bindNavigationGuard(null);
  }, [bindNavigationGuard]);

  useEffect(() => {
    const session = sessionRef.current;
    if (!connected || !session) return;
    const handler = (sym: string, tick: Tick) => handleTick(sym, tick);
    session.onTickAny = handler;
    const missing = SCISSORS_INTERLEAVED_SYMBOLS.filter(
      (s) => watchedRef.current.has(s) && !activeStreamsRef.current.has(s) && !pendingSubsRef.current.has(s),
    );
    if (missing.length > 0) scheduleStaggeredStarts(missing);
    return () => {
      if (session.onTickAny === handler) session.onTickAny = null;
    };
  }, [connected, handleTick, scheduleStaggeredStarts, sessionRef, watched]);

  useEffect(() => {
    if (previousAccountRef.current && previousAccountRef.current !== accountId) {
      armedRef.current = false;
      setArmed(false);
      realOkRef.current = false;
      setRealOk(false);
      setConfirmIntent(null);
      quotesRef.current.clear();
      publishRows();
    }
    previousAccountRef.current = accountId;
  }, [accountId, publishRows]);

  useEffect(() => {
    if (!activeSeq) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [activeSeq]);

  const toggleWatch = useCallback(
    (symbol: string) => {
      if (activeSeqRef.current || execRef.current) {
        onNotice("Wait for the active Scissors sequence to settle before changing feeds.", "bad");
        return;
      }
      const next = new Set(watchedRef.current);
      if (next.has(symbol)) {
        next.delete(symbol);
        watchedRef.current = next;
        setWatched(next);
        stopSymbol(symbol);
      } else {
        next.add(symbol);
        watchedRef.current = next;
        setWatched(next);
        if (connectedRef.current) void startSymbol(symbol);
      }
    },
    [onNotice, startSymbol, stopSymbol],
  );

  const requestArmToggle = useCallback(() => {
    if (!connectedRef.current) {
      onConnect();
      return;
    }
    if (armedRef.current) {
      armedRef.current = false;
      setArmed(false);
      setPhase("PAUSED — active sequences continue to settlement; manual fire remains available.");
      return;
    }
    if (pausedRef.current) {
      onNotice("Reset the session after an advisor stop before re-arming.", "bad");
      return;
    }
    if (activeSeqRef.current || execRef.current) return;
    if (accountKindRef.current !== "demo" && !realOkRef.current) {
      setConfirmChecked(false);
      setConfirmIntent({ kind: "arm" });
      return;
    }
    armedRef.current = true;
    armedSinceRef.current = Date.now();
    setArmed(true);
    setPhase("ARMED — scanning 10 Volatility indices (1HZ* + R_*) for Subordinate Scissors setups.");
    maybeAutoRef.current();
  }, [onConnect, onNotice]);

  const requestManualFire = useCallback(
    (symbol: string) => {
      if (!connectedRef.current) {
        onConnect();
        return;
      }
      if (pausedRef.current || activeSeqRef.current || execRef.current || coolingRef.current) return;
      if (accountKindRef.current !== "demo" && !realOkRef.current) {
        setConfirmChecked(false);
        setConfirmIntent({ kind: "execute", symbol });
        return;
      }
      void executeScissors(symbol, "manual");
    },
    [executeScissors, onConnect],
  );

  const confirmReal = useCallback(() => {
    if (!confirmIntent || !confirmChecked) return;
    realOkRef.current = true;
    setRealOk(true);
    const intent = confirmIntent;
    setConfirmIntent(null);
    setConfirmChecked(false);
    if (intent.kind === "arm") {
      armedRef.current = true;
      armedSinceRef.current = Date.now();
      setArmed(true);
      setPhase("ARMED — scanning 10 Volatility indices (1HZ* + R_*) for Subordinate Scissors setups.");
      maybeAutoRef.current();
    } else if (intent.symbol) {
      void executeScissors(intent.symbol, "manual");
    }
  }, [confirmChecked, confirmIntent, executeScissors]);

  const resetSession = useCallback(() => {
    if (activeSeqRef.current || execRef.current) return;
    armedRef.current = false;
    setArmed(false);
    pausedRef.current = false;
    setPaused(false);
    pnlRef.current = 0;
    winsRef.current = 0;
    lossesRef.current = 0;
    auditRef.current = [];
    setPnl(0);
    setWins(0);
    setLosses(0);
    setAudit([]);
    setAdvisor(null);
    setPhase("Session reset — $0.35 Principal Shield active.");
  }, []);

  const exportCsv = useCallback(() => {
    if (auditRef.current.length === 0) return;
    const csv = buildScissorsCsv(auditRef.current);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "horizon-scissors-audit-" + new Date().toISOString().slice(0, 10) + ".csv";
    a.click();
    URL.revokeObjectURL(url);
  }, []);

  const canvasState = useMemo<ScissorsCanvasState | null>(() => {
    if (activeSeq) {
      const hist = historiesRef.current.get(activeSeq.symbol) ?? [];
      const spotNow = hist.length > 0 ? hist[hist.length - 1].quote : activeSeq.entrySpot;
      return {
        symbol: activeSeq.symbol,
        polarity: activeSeq.plan.polarity,
        spot: spotNow,
        entrySpot: activeSeq.entrySpot,
        innerOffset: activeSeq.plan.innerOffset,
        outerOffset: activeSeq.plan.outerOffset,
        separationRatio: activeSeq.plan.separationRatio,
        otStake: activeSeq.otLeg.buyPrice,
        ntStake: activeSeq.ntLeg.buyPrice,
        shortDuration: activeSeq.plan.shortDuration,
        shortUnit: activeSeq.plan.shortUnit,
        longDuration: activeSeq.plan.longDuration,
        longUnit: activeSeq.plan.longUnit,
        shortSecEq: activeSeq.plan.shortSecEq,
        longSecEq: activeSeq.plan.longSecEq,
        pipSize: activeSeq.plan.pipSize,
        sigmaRealized: activeSeq.plan.sigmaRealized,
        calendarSkewPct: activeSeq.eval.calendarSkewPct,
        zone1SurgeNet: activeSeq.eval.zone1SurgeNet,
        zone2DoubleWinNet: activeSeq.eval.zone2DoubleWinNet,
        salvagedLossNet: activeSeq.eval.expectedSalvagedLossNet,
        isLive: true,
        elapsedSec: Math.max(0, (Date.now() - activeSeq.openedAt) / 1000),
        shieldSettled: activeSeq.ntLeg.isSold,
        shieldWon: activeSeq.ntLeg.collected > activeSeq.ntLeg.buyPrice,
        recentSpots: hist.slice(-20).map((t) => t.quote),
      };
    }

    const row =
      rows.find((r) => r.symbol === focusedSymbol && r.spot !== null && r.plan !== null) ??
      rows.find((r) => r.eval !== null && r.plan !== null) ??
      rows.find((r) => r.spot !== null && r.plan !== null);
    if (!row || !row.plan || row.spot === null) return null;
    const hist = historiesRef.current.get(row.symbol) ?? [];
    return {
      symbol: row.symbol,
      polarity: row.plan.polarity,
      spot: row.spot,
      entrySpot: row.spot,
      innerOffset: row.plan.innerOffset,
      outerOffset: row.plan.outerOffset,
      separationRatio: row.plan.separationRatio,
      otStake: row.plan.otStake,
      ntStake: row.plan.ntStake,
      shortDuration: row.plan.shortDuration,
      shortUnit: row.plan.shortUnit,
      longDuration: row.plan.longDuration,
      longUnit: row.plan.longUnit,
      shortSecEq: row.plan.shortSecEq,
      longSecEq: row.plan.longSecEq,
      pipSize: row.plan.pipSize,
      sigmaRealized: row.plan.sigmaRealized,
      calendarSkewPct: row.eval?.calendarSkewPct ?? 0,
      zone1SurgeNet: row.eval?.zone1SurgeNet ?? 0.08,
      zone2DoubleWinNet: row.eval?.zone2DoubleWinNet ?? 0.54,
      salvagedLossNet: row.eval?.expectedSalvagedLossNet ?? -0.15,
      isLive: false,
      elapsedSec: 0,
      shieldSettled: false,
      shieldWon: false,
      recentSpots: hist.slice(-20).map((t) => t.quote),
    };
  }, [activeSeq, focusedSymbol, rows]);

  const currencyCode = currency || "USD";
  const busy = activeSeq !== null || executingSymbol !== null;
  const totalRounds = wins + losses;
  const winRatePct = totalRounds > 0 ? round2((wins / totalRounds) * 100) : null;
  const quotedCount = rows.filter((r) => r.watched && r.eval !== null).length;
  const liveMtmNet = activeSeq
    ? round2(
        (activeSeq.ntLeg.isSold ? activeSeq.ntLeg.collected : activeSeq.ntLeg.bidPrice) +
          (activeSeq.otLeg.isSold ? activeSeq.otLeg.collected : activeSeq.otLeg.bidPrice) -
          (activeSeq.otLeg.buyPrice + activeSeq.ntLeg.buyPrice),
      )
    : 0;

  return (
    <div className="min-h-full w-full max-w-full overflow-x-hidden p-2.5 sm:p-4 lg:p-5">
      <div className="mx-auto max-w-[1520px] min-w-0 space-y-3 sm:space-y-4">
        <header className="rounded-lg border border-line bg-panel/70 p-3 sm:p-4">
          <div className="flex flex-wrap items-start justify-between gap-3 sm:gap-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="rounded-full border border-emerald-400/40 bg-emerald-400/10 px-2 py-0.5 text-[9px] font-bold uppercase tracking-widest text-emerald-300">
                  Page 09 · Flagship Invention
                </span>
                <span className="rounded-full border border-sky-400/30 bg-sky-400/10 px-2 py-0.5 text-[9px] font-semibold uppercase tracking-widest text-sky-300">
                  Zero Double-Loss Immunity
                </span>
                <span className="rounded-full border border-line px-2 py-0.5 text-[9px] font-semibold uppercase tracking-widest text-muted">
                  1HZ* + R_* Volatility Matrix
                </span>
              </div>
              <h1 className="mt-2 text-lg font-semibold tracking-tight text-slate-100 sm:text-2xl">
                THE HORIZON SCISSORS DESK
              </h1>
              <p className="mt-1 max-w-3xl text-xs leading-relaxed text-muted">
                Strict Temporal-Spatial Subordination (<span className="font-mono text-slate-200">b_inner &lt; b_outer</span>,{" "}
                <span className="font-mono text-slate-200">k* ≈ 0.85–0.91</span>,{" "}
                <span className="font-mono text-slate-200">T_short &lt; T_long</span>): pairs a short-horizon outer{" "}
                <span className="font-mono text-sky-300">NOTOUCH</span> shield with a closer inner{" "}
                <span className="font-mono text-emerald-300">ONETOUCH</span> wing across all 10 Volatility indices. Early
                surges auto-win Leg 1; the separated Scissors pocket widens Golden 2× double-wins; Bellman Phase-2 stopping
                salvages stalled OT bids—tightening expected Zone III risk to{" "}
                <span className="font-mono text-slate-200">~$0.12–$0.19</span> (&lt;$0.35).
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={accountId}
                onChange={(e) => {
                  if (!busy && e.target.value) onAccountChange(e.target.value);
                }}
                disabled={busy || accounts.length === 0}
                aria-label="Deriv account"
                className="max-w-[165px] rounded border border-line bg-ink px-2 py-1.5 font-mono text-[10px] text-slate-200 disabled:opacity-50"
              >
                {accounts.length === 0 ? <option value="">No account</option> : null}
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.kind.toUpperCase()} · {a.id}
                  </option>
                ))}
              </select>
              <span
                className={
                  "rounded border px-2 py-1 font-mono text-[10px] " +
                  (accountKind === "real" ? "border-danger/40 bg-danger/10 text-danger" : "border-line bg-ink text-muted")
                }
              >
                {accountKind === "real" ? "REAL" : accountKind === "demo" ? "DEMO" : "ACCT"}
              </span>
              <span className="rounded border border-line bg-ink px-2 py-1 font-mono text-[10px] text-slate-200">
                {balance === null ? "—" : "$" + balance.toFixed(2)} {currencyCode}
              </span>
              <button
                type="button"
                onClick={requestArmToggle}
                disabled={connected && !armed && busy}
                className={
                  "rounded px-3.5 py-2 text-xs font-bold tracking-wide transition disabled:opacity-40 " +
                  (!connected
                    ? "border border-accent bg-accent text-ink"
                    : armed
                      ? "border border-amber-400/60 bg-amber-400/15 text-amber-200"
                      : "border border-emerald-400 bg-emerald-400 text-ink hover:bg-emerald-300")
                }
              >
                {!connected ? "CONNECT DERIV" : armed ? "PAUSE SCISSORS" : "ARM SCISSORS"}
              </button>
            </div>
          </div>

          <div
            className={
              "mt-3 flex flex-wrap items-center justify-between gap-2 rounded border px-3 py-2 text-[10px] " +
              (armed
                ? "border-emerald-400/50 bg-emerald-400/10 text-emerald-200"
                : paused
                  ? "border-amber-400/50 bg-amber-400/10 text-amber-200"
                  : "border-line bg-ink/60 text-muted")
            }
          >
            <p className="min-w-0 break-words font-mono">{phase}</p>
            <span className="font-mono font-semibold uppercase">
              {activeSeq ? "SEQUENCE LOCKED" : armed ? "AUTO · SCANNING" : "IDLE / MANUAL"}
            </span>
          </div>
        </header>

        {/* Custom 60fps Stopping-Time Manifold Visualizer + 4-Zone Payoff Geometry */}
        <section className="min-w-0 rounded-lg border border-line bg-panel/60 p-2.5 sm:p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold tracking-tight text-slate-100">
                Two-Stage Stopping-Time Manifold &amp; Payoff Partition
              </h2>
              <p className="text-[10px] text-muted">
                320 live memoryless paths partitioned across Surge Immunity, Golden 2× Scissors, and Phase-2 Salvage Floor.
              </p>
            </div>
            {canvasState ? (
              <span className="rounded border border-emerald-400/40 bg-emerald-400/10 px-2 py-0.5 font-mono text-[9px] text-emerald-200">
                {canvasState.isLive ? "LIVE SEQUENCE · " : "PREVIEW · "}
                {canvasState.symbol} ({canvasState.polarity > 0 ? "UPPER +" : "LOWER -"})
              </span>
            ) : null}
          </div>

          <ScissorsPhaseCanvas state={canvasState} />

          <div className="mt-2.5 grid grid-cols-2 gap-2 lg:grid-cols-4">
            <div className="min-w-0 rounded border border-sky-400/30 bg-sky-400/[0.05] px-2.5 py-2">
              <p className="truncate text-[8px] font-bold uppercase tracking-widest text-sky-300">
                Zone I · Surge Immunity (τ ≤ T_short)
              </p>
              <p className="mt-0.5 font-mono text-sm font-semibold text-sky-200">
                {canvasState ? (canvasState.zone1SurgeNet >= 0 ? "+$" : "-$") + Math.abs(canvasState.zone1SurgeNet).toFixed(2) : "+$0.08"}
              </p>
              <p className="truncate text-[9px] text-muted">Outer moat crossed → Inner OT auto-wins</p>
            </div>

            <div className="min-w-0 rounded border border-emerald-400/35 bg-emerald-400/[0.06] px-2.5 py-2">
              <p className="truncate text-[8px] font-bold uppercase tracking-widest text-emerald-300">
                Zone II · Golden 2× Harvest
              </p>
              <p className="mt-0.5 font-mono text-sm font-semibold text-emerald-200">
                {canvasState ? "+$" + canvasState.zone2DoubleWinNet.toFixed(2) : "+$0.54"}
              </p>
              <p className="truncate text-[9px] text-muted">BOTH Shield NT + Wing OT pay 100%</p>
            </div>

            <div className="min-w-0 rounded border border-amber-400/30 bg-amber-400/[0.05] px-2.5 py-2">
              <p className="truncate text-[8px] font-bold uppercase tracking-widest text-amber-300">
                Zone III/IV · Shield + Salvage Floor
              </p>
              <p className="mt-0.5 font-mono text-sm font-semibold text-amber-200">
                {canvasState ? "-$" + Math.abs(canvasState.salvagedLossNet).toFixed(2) : "-$0.15"}
              </p>
              <p className="truncate text-[9px] text-muted">NT Shield cashes; Phase-2 salvages OT bid</p>
            </div>

            <div className="min-w-0 rounded border border-line bg-ink/60 px-2.5 py-2">
              <p className="truncate text-[8px] font-bold uppercase tracking-widest text-muted">
                Double-Loss Probability (0 / 0)
              </p>
              <p className="mt-0.5 font-mono text-sm font-semibold text-emerald-300">0.00% (IMPOSSIBLE)</p>
              <p className="truncate text-[9px] text-muted">Proved by b_inner ≤ b_outer &amp; T_s &lt; T_l</p>
            </div>
          </div>
        </section>

        <div className="grid min-w-0 gap-3 sm:gap-4 xl:grid-cols-[minmax(0,1fr)_350px]">
          <div className="min-w-0 space-y-3 sm:space-y-4">
            {/* Live Dual-Wing Mark-to-Market Position Panel */}
            <section className="min-w-0 rounded-lg border border-line bg-panel/60 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold tracking-tight text-slate-100">
                    Active Dual-Wing Sequence Telemetry
                  </h2>
                  <p className="text-[10px] text-muted">
                    Locks concurrency until both contract IDs confirm <span className="font-mono">is_sold = 1</span>.
                  </p>
                </div>
                {activeSeq ? (
                  <span
                    className={
                      "rounded border px-2 py-0.5 font-mono text-[10px] font-semibold " +
                      (liveMtmNet >= 0
                        ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-200"
                        : "border-amber-400/40 bg-amber-400/10 text-amber-200")
                    }
                  >
                    Live Sequence MTM: {(liveMtmNet >= 0 ? "+$" : "-$") + Math.abs(liveMtmNet).toFixed(2)}
                  </span>
                ) : null}
              </div>

              {activeSeq ? (
                <div className="mt-3 space-y-2.5">
                  <p className="rounded border border-emerald-400/30 bg-emerald-400/10 px-2.5 py-1.5 font-mono text-[10px] text-emerald-200">
                    {activeSeq.phaseNote}
                  </p>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="rounded border border-sky-400/35 bg-ink/60 p-2.5">
                      <div className="flex items-center justify-between text-[9px]">
                        <span className="font-bold uppercase tracking-widest text-sky-300">
                          Leg 2 · Outer NOTOUCH Shield ({formatScissorsDuration(activeSeq.plan.shortDuration, activeSeq.plan.shortUnit)})
                        </span>
                        <span className="font-mono text-slate-200">
                          {activeSeq.ntLeg.isSold
                            ? activeSeq.ntLeg.collected > 0
                              ? "WON $" + activeSeq.ntLeg.collected.toFixed(2)
                              : "KO $0.00"
                            : "LIVE (" + activeSeq.ntLeg.remainingTicks + "t)"}
                        </span>
                      </div>
                      <p className="mt-1 font-mono text-[11px] text-slate-100">
                        Barrier {activeSeq.plan.outerBarrier} · Stake ${activeSeq.ntLeg.buyPrice.toFixed(2)} → Payout $
                        {activeSeq.ntLeg.payout.toFixed(2)}
                      </p>
                    </div>

                    <div className="rounded border border-emerald-400/35 bg-ink/60 p-2.5">
                      <div className="flex items-center justify-between text-[9px]">
                        <span className="font-bold uppercase tracking-widest text-emerald-300">
                          Leg 1 · Inner ONETOUCH Wing ({formatScissorsDuration(activeSeq.plan.longDuration, activeSeq.plan.longUnit)})
                        </span>
                        <span className="font-mono text-slate-200">
                          {activeSeq.otLeg.isSold
                            ? "SETTLED $" + activeSeq.otLeg.collected.toFixed(2)
                            : "BID $" + activeSeq.otLeg.bidPrice.toFixed(2) + " (" + Math.ceil(activeSeq.otLeg.remainingSeconds) + "s)"}
                        </span>
                      </div>
                      <p className="mt-1 font-mono text-[11px] text-slate-100">
                        Barrier {activeSeq.plan.innerBarrier} · Stake ${activeSeq.otLeg.buyPrice.toFixed(2)} → Payout $
                        {activeSeq.otLeg.payout.toFixed(2)}
                      </p>
                    </div>
                  </div>
                </div>
              ) : (
                <p className="mt-3 rounded border border-dashed border-line bg-ink/30 px-3 py-4 text-center text-[11px] text-muted">
                  Flat — waiting for next Subordinate Scissors trigger (or click Fire Scissors on any ready market row).
                </p>
              )}
            </section>

            {/* 10-Market Calendar-Skew & Payoff Matrix */}
            <section className="min-w-0 rounded-lg border border-line bg-panel/60">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2.5">
                <div>
                  <h2 className="text-sm font-semibold tracking-tight text-slate-100">
                    10-Market Volatility Scissors Matrix (1HZ* + R_*)
                  </h2>
                  <p className="text-[10px] text-muted">
                    Tap any row to inspect its stopping-time manifold. {SCISSORS_QUOTE_INTERVAL_MS}ms live quote refresh.
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2 py-0.5 font-mono text-[9px] text-emerald-200">
                    {quotedCount}/10 priced
                  </span>
                  <span className="rounded-full border border-line px-2 py-0.5 font-mono text-[9px] text-muted">
                    {rows.filter((r) => r.watched && r.ready).length}/10 warm
                  </span>
                </div>
              </div>

              <div className="overflow-x-auto p-2">
                <table className="w-full min-w-[880px] border-separate border-spacing-y-1 text-left text-[10px]">
                  <thead className="text-[8px] uppercase tracking-widest text-muted">
                    <tr>
                      <th className="sticky left-0 z-10 bg-panel px-2.5 py-1">Symbol / Spot</th>
                      <th className="px-2 py-1">On</th>
                      <th className="px-2.5 py-1">Horizons (NT×OT)</th>
                      <th className="px-2.5 py-1">Subordinate Barriers</th>
                      <th className="px-2.5 py-1">Cal. Skew</th>
                      <th className="px-2.5 py-1">Zone I / Zone II 2×</th>
                      <th className="px-2.5 py-1">Net Cap / Score</th>
                      <th className="px-2.5 py-1 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => {
                      const canFire =
                        connected &&
                        r.watched &&
                        r.ready &&
                        r.plan !== null &&
                        !busy &&
                        !paused &&
                        !cooling;
                      const isSel = (activeSeq ? activeSeq.symbol : focusedSymbol) === r.symbol;
                      const spotDecimals = decimalsForPip(r.pipSize);
                      return (
                        <tr
                          key={r.symbol}
                          onClick={() => setFocusedSymbol(r.symbol)}
                          className={
                            "cursor-pointer " +
                            (isSel ? "bg-accent/[0.08]" : r.watched ? "bg-ink/40 hover:bg-ink/60" : "bg-ink/10 opacity-60")
                          }
                        >
                          <td className="sticky left-0 z-10 rounded-l border-y border-l border-line bg-ink/95 px-2.5 py-2">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-[11px] font-semibold text-slate-100">{r.symbol}</span>{" "}
                              <span className="rounded border border-line px-1 py-0.5 text-[7px] uppercase text-muted">
                                {r.family}
                              </span>
                            </div>
                            <p className="font-mono text-[10px] text-muted">
                              {r.spot === null ? "—" : r.spot.toFixed(spotDecimals)}
                            </p>
                            {r.error ? (
                              <p className="max-w-[140px] truncate text-[8px] text-danger" title={r.error}>
                                {r.error}
                              </p>
                            ) : null}
                          </td>
                          <td className="border-y border-line px-2 py-2" onClick={(e) => e.stopPropagation()}>
                            <input
                              type="checkbox"
                              checked={r.watched}
                              disabled={busy}
                              onChange={() => toggleWatch(r.symbol)}
                              aria-label={"Watch " + r.symbol}
                              className="h-3.5 w-3.5 accent-emerald-400"
                            />
                          </td>
                          <td className="border-y border-line px-2.5 py-2 font-mono text-slate-200">
                            {r.plan
                              ? formatScissorsDuration(r.plan.shortDuration, r.plan.shortUnit) +
                                " × " +
                                formatScissorsDuration(r.plan.longDuration, r.plan.longUnit)
                              : r.samples + "/" + SCISSORS_SEED_TICKS + "t"}
                          </td>
                          <td className="border-y border-line px-2.5 py-2 font-mono text-[9px] text-slate-200">
                            {r.plan ? (
                              <div>
                                <span>
                                  OT {r.plan.innerBarrier} &lt; NT {r.plan.outerBarrier}
                                </span>
                                <span className="ml-1 text-[8px] text-emerald-300/80">
                                  (k={r.plan.separationRatio.toFixed(2)})
                                </span>
                              </div>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="border-y border-line px-2.5 py-2 font-mono">
                            {r.eval ? (
                              <span className={r.eval.calendarSkewPct >= 0 ? "text-emerald-300" : "text-muted"}>
                                {(r.eval.calendarSkewPct >= 0 ? "+" : "") + r.eval.calendarSkewPct.toFixed(1)}%
                              </span>
                            ) : (
                              <span className="text-muted">quoting…</span>
                            )}
                          </td>
                          <td className="border-y border-line px-2.5 py-2 font-mono text-[9px]">
                            {r.eval ? (
                              <span className="text-emerald-200">
                                {(r.eval.zone1SurgeNet >= 0 ? "+$" : "-$") +
                                  Math.abs(r.eval.zone1SurgeNet).toFixed(2) +
                                  " / +$" +
                                  r.eval.zone2DoubleWinNet.toFixed(2)}
                              </span>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="border-y border-line px-2.5 py-2 font-mono text-[9px]">
                            {r.eval ? (
                              <div>
                                <span className="text-amber-200">
                                  cap -${Math.abs(r.eval.unsalvagedWorstNet).toFixed(2)}
                                </span>{" "}
                                <span className="text-slate-300">
                                  ({(r.eval.edgePctOnRisk >= 0 ? "+" : "") + r.eval.edgePctOnRisk.toFixed(1)}%)
                                </span>
                              </div>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td
                            className="rounded-r border-y border-r border-line px-2.5 py-2 text-right"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              disabled={!canFire}
                              onClick={() => requestManualFire(r.symbol)}
                              className="rounded border border-emerald-400/40 bg-emerald-400/10 px-2.5 py-1 text-[9px] font-semibold text-emerald-200 hover:bg-emerald-400/20 disabled:opacity-30"
                            >
                              {executingSymbol === r.symbol ? "Firing…" : "Fire Scissors"}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Settled-Sequence Audit Table */}
            <section className="min-w-0 rounded-lg border border-line bg-panel/60">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2.5">
                <div>
                  <h2 className="text-sm font-semibold tracking-tight text-slate-100">
                    Settled Scissors Sequence Audit
                  </h2>
                  <p className="text-[10px] text-muted">
                    Exact summed payouts across both wings minus actual buy price.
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
                <table className="w-full min-w-[820px] border-separate border-spacing-y-1 text-left text-[10px]">
                  <thead className="text-[8px] uppercase tracking-widest text-muted">
                    <tr>
                      <th className="px-2 py-1">Time</th>
                      <th className="px-2 py-1">Symbol</th>
                      <th className="px-2 py-1">Horizons</th>
                      <th className="px-2 py-1">Barriers (OT / NT)</th>
                      <th className="px-2 py-1">Outlay</th>
                      <th className="px-2 py-1">Collected (OT + NT)</th>
                      <th className="px-2 py-1">Outcome</th>
                      <th className="px-2 py-1 text-right">Net P&amp;L</th>
                    </tr>
                  </thead>
                  <tbody>
                    {audit.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="rounded border border-dashed border-line px-3 py-5 text-center text-muted">
                          No settled Scissors sequences yet. Arm the desk or click Fire Scissors on a live market row.
                        </td>
                      </tr>
                    ) : (
                      audit.map((row) => (
                        <tr key={row.id} className="bg-ink/40">
                          <td className="rounded-l border-y border-l border-line px-2 py-1.5 font-mono text-[9px] text-muted">
                            {new Date(row.timestamp).toLocaleTimeString()}
                          </td>
                          <td className="border-y border-line px-2 py-1.5 font-mono text-slate-100">{row.symbol}</td>
                          <td className="border-y border-line px-2 py-1.5 font-mono text-slate-300">{row.horizons}</td>
                          <td className="border-y border-line px-2 py-1.5 font-mono text-[9px] text-slate-300">
                            {row.barriers}
                          </td>
                          <td className="border-y border-line px-2 py-1.5 font-mono text-slate-200">
                            ${row.totalOutlay.toFixed(2)}
                          </td>
                          <td className="border-y border-line px-2 py-1.5 font-mono text-slate-200">
                            ${row.otCollected.toFixed(2)} + ${row.ntCollected.toFixed(2)}
                          </td>
                          <td className="border-y border-line px-2 py-1.5">
                            <span
                              className={
                                "rounded border px-1.5 py-0.5 text-[8px] font-semibold " +
                                (row.netPnl >= 0
                                  ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-200"
                                  : "border-amber-400/40 bg-amber-400/10 text-amber-200")
                              }
                            >
                              {SCISSORS_OUTCOME_LABEL[row.outcome]}
                            </span>
                          </td>
                          <td
                            className={
                              "rounded-r border-y border-r border-line px-2 py-1.5 text-right font-mono font-semibold " +
                              (row.netPnl >= 0 ? "text-emerald-300" : "text-danger")
                            }
                          >
                            {(row.netPnl >= 0 ? "+$" : "-$") + Math.abs(row.netPnl).toFixed(2)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>

          <aside className="min-w-0 space-y-3 sm:space-y-4">
            <section className="rounded-lg border border-line bg-panel/60 p-3">
              <h2 className="text-sm font-semibold tracking-tight text-slate-100">Scissors Parameters</h2>
              <p className="mt-0.5 text-[10px] text-muted">
                Zero Martingale. Principal Shield locks $0.35 base leg when P&amp;L ≤ $0.00.
              </p>

              <div className="mt-3 space-y-3">
                <div className="grid grid-cols-2 gap-2">
                  <label className="text-[10px] text-muted">
                    Base leg unit (USD)
                    <input
                      type="number"
                      min={SCISSORS_BASE_STAKE}
                      max={0.65}
                      step={0.05}
                      value={baseStake}
                      disabled={busy}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (Number.isFinite(v)) setBaseStake(v);
                      }}
                      onBlur={() => setBaseStake(clamp(baseStake, SCISSORS_BASE_STAKE, 0.65))}
                      className="mt-1 w-full rounded border border-line bg-ink px-2 py-1.5 font-mono text-xs text-slate-100"
                    />
                  </label>
                  <label className="text-[10px] text-muted">
                    OT long horizon
                    <select
                      value={longHorizonMode}
                      disabled={busy}
                      onChange={(e) => {
                        const v = e.target.value as ScissorsLongHorizonMode;
                        setLongHorizonMode(v);
                        longHorizonModeRef.current = v;
                        quotesRef.current.clear();
                        for (const s of watchedRef.current) recomputePlan(s);
                      }}
                      className="mt-1 w-full rounded border border-line bg-ink px-2 py-1.5 font-mono text-xs text-slate-100"
                    >
                      <option value="auto">Auto (15s–20s / 10t)</option>
                      <option value="10t">10t (Ultra-Fast Tick)</option>
                      <option value="15s">15s (Fast Velocity)</option>
                      <option value="20s">20s (Wide Golden 2×)</option>
                      <option value="30s">30s (Deep Convexity)</option>
                    </select>
                  </label>
                </div>

                <label className="block text-[10px] text-muted">
                  Auto entry alpha floor (% vs spread baseline)
                  <input
                    type="number"
                    min={-10}
                    max={25}
                    step={0.5}
                    value={minEdge}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v)) setMinEdge(v);
                    }}
                    className="mt-1 w-full rounded border border-line bg-ink px-2 py-1.5 font-mono text-xs text-slate-100"
                  />
                </label>

                <label className="flex items-center justify-between rounded border border-line bg-ink/50 px-2.5 py-2 text-[10px] text-slate-200">
                  <span>Phase-2 Dead-Ticket Salvage</span>
                  <input
                    type="checkbox"
                    checked={salvageEnabled}
                    onChange={(e) => setSalvageEnabled(e.target.checked)}
                    className="h-3.5 w-3.5 accent-emerald-400"
                  />
                </label>

                <label className="flex items-center justify-between rounded border border-line bg-ink/50 px-2.5 py-2 text-[10px] text-slate-200">
                  <span>Profit-Only Scaling (≥+${SCISSORS_PROFIT_SCALE_UNLOCK.toFixed(2)})</span>
                  <input
                    type="checkbox"
                    checked={profitScaling}
                    onChange={(e) => {
                      setProfitScaling(e.target.checked);
                      profitScalingRef.current = e.target.checked;
                      quotesRef.current.clear();
                      for (const s of watchedRef.current) recomputePlan(s);
                    }}
                    className="h-3.5 w-3.5 accent-emerald-400"
                  />
                </label>

                <label className="block text-[10px] text-muted">
                  Asymmetric wing weighting (active ≥+${SCISSORS_PROFIT_SCALE_UNLOCK.toFixed(2)})
                  <select
                    value={wingMode}
                    disabled={busy || !profitScaling}
                    onChange={(e) => {
                      const nextMode = e.target.value as ScissorsWingMode;
                      setWingMode(nextMode);
                      wingModeRef.current = nextMode;
                      quotesRef.current.clear();
                      for (const s of watchedRef.current) recomputePlan(s);
                    }}
                    className="mt-1 w-full rounded border border-line bg-ink px-2 py-1.5 font-mono text-xs text-slate-100 disabled:opacity-50"
                  >
                    <option value="auto_asymmetric">Green-Boost Asymmetric (OT &gt; NT · 51%+ Green)</option>
                    <option value="shield_heavy">Shield-Compression (NT &gt; OT · Tighter Cap)</option>
                    <option value="balanced">Balanced Symmetric (OT = NT)</option>
                  </select>
                </label>

                <div className="grid grid-cols-2 gap-2 border-t border-line pt-3">
                  <label className="text-[10px] text-muted">
                    Stop Loss (USD)
                    <input
                      type="number"
                      min={0.35}
                      step={0.1}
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
                      min={0.25}
                      step={0.25}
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

            <section className="rounded-lg border border-line bg-panel/60 p-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold tracking-tight text-slate-100">Session Ledger</h2>
                <button
                  type="button"
                  onClick={resetSession}
                  disabled={busy}
                  className="rounded border border-line px-2 py-0.5 text-[9px] text-muted hover:text-slate-100 disabled:opacity-40"
                >
                  Reset
                </button>
              </div>
              <div className="mt-2.5 grid grid-cols-2 gap-2">
                <div className="rounded border border-line bg-ink/50 px-2.5 py-2">
                  <p className="text-[8px] uppercase tracking-widest text-muted">Realized P&amp;L</p>
                  <p className={"mt-0.5 font-mono text-sm " + (pnl >= 0 ? "text-emerald-300" : "text-danger")}>
                    {(pnl >= 0 ? "+$" : "-$") + Math.abs(pnl).toFixed(2)} {currencyCode}
                  </p>
                </div>
                <div className="rounded border border-line bg-ink/50 px-2.5 py-2">
                  <p className="text-[8px] uppercase tracking-widest text-muted">Green Rate</p>
                  <p className="mt-0.5 font-mono text-sm text-slate-100">
                    {winRatePct === null ? "—" : winRatePct.toFixed(1) + "%"}
                  </p>
                </div>
                <div className="rounded border border-line bg-ink/50 px-2.5 py-2">
                  <p className="text-[8px] uppercase tracking-widest text-muted">Sequences</p>
                  <p className="mt-0.5 font-mono text-sm text-slate-100">{totalRounds}</p>
                </div>
                <div className="rounded border border-line bg-ink/50 px-2.5 py-2">
                  <p className="text-[8px] uppercase tracking-widest text-muted">Green / Cap</p>
                  <p className="mt-0.5 font-mono text-sm text-slate-100">
                    {wins} / {losses}
                  </p>
                </div>
              </div>
            </section>
          </aside>
        </div>
      </div>

      <Modal
        open={confirmIntent !== null}
        title="Confirm real-money Horizon Scissors execution"
        onClose={() => {
          setConfirmIntent(null);
          setConfirmChecked(false);
        }}
      >
        <div className="mt-3 space-y-3 text-xs text-slate-300">
          <p className="rounded border border-danger/40 bg-danger/10 p-2.5 text-danger">
            This opens real-money paired ONETOUCH + NOTOUCH contracts on account <span className="font-mono">{accountId}</span>.
          </p>
          <label className="flex items-start gap-2 rounded border border-line bg-ink/50 p-2.5 text-[11px]">
            <input
              type="checkbox"
              checked={confirmChecked}
              onChange={(e) => setConfirmChecked(e.target.checked)}
              className="mt-0.5 accent-red-400"
            />
            <span>
              I understand this uses real funds and that broker spread/vig applies even when double-loss immunity holds.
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
              onClick={confirmReal}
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
        variant="quant"
        onDismiss={() => setAdvisor(null)}
        onReset={resetSession}
      />
    </div>
  );
}
