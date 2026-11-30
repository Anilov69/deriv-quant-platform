/**
 * Page 01 — The Stochastic Tri-Gap Engine (#/gap-engine).
 *
 * S-Tier First-Principles Re-Engineering:
 * - Concurrent 10-Market Scanner across Continuous 1s Volatility (1HZ10V–1HZ100V)
 *   and Jump-Diffusion Indices (JD10–JD100), warming within ~25 ticks.
 * - Zero retail indicators & Zero Martingale ($0.35 base stake on $13.00 reference
 *   bankroll, profit-funded Quarter-Kelly capped <= $0.70, instant snap-back to $0.35
 *   whenever session Net P&L <= $0.00).
 * - N_0 = 24 Dual-Layer Bayesian Shrinkage + Broadie-Glasserman-Kou (1997) discrete
 *   barrier continuity shift + Merton Bipower post-shock skew arbitrage.
 * - Strict >= +5.0% vig-adjusted Net EV gate + Active Mid-Flight Exit Harvester
 *   (>= 60% max profit capture + structural invalidation salvage + Final-Tick Guard).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";
import type { Account, ContractOffer, DerivSession, Quote, QuoteRequest, SymbolInfo, Tick } from "@/deriv";
import { DerivError, isRateLimit } from "@/deriv";
import GapManifoldCanvas from "@/components/GapManifoldCanvas";
import type { GapManifoldCanvasState } from "@/components/GapManifoldCanvas";
import {
  buildGapAuditCsv,
  buildGapCandidatePlan,
  clampGap,
  computeGapSessionMetrics,
  computeSessionRatchetFloor,
  computeTicketRatchetFloor,
  decimalsForPip,
  estimateGapMicrostructure,
  evaluateGapMidFlightExit,
  evaluateGapQuote,
  extractGapCapabilities,
  GAP_ARCHETYPE_LABEL,
  GAP_BASE_STAKE,
  GAP_COOLDOWN_MS,
  GAP_DEFAULT_HARVEST_PCT,
  GAP_DEFAULT_MIN_EV,
  GAP_DEFAULT_STOP_LOSS,
  GAP_DEFAULT_TAKE_PROFIT,
  GAP_INTERLEAVED_SYMBOLS,
  GAP_MAX_LOSS_CAP,
  GAP_MIN_EV_HARD_FLOOR,
  GAP_PRIOR_PSEUDO_OBS,
  GAP_QUOTE_CYCLE_MS,
  GAP_QUOTE_TTL_MS,
  GAP_SEED_TICKS,
  GAP_STAGGER_MS,
  GAP_SYMBOLS,
  GAP_UNIVERSE,
  GAP_WARM_TICKS,
  gapMarketMeta,
  round2,
  sanitizeGapBarrier,
  sizeGapProtectedStake,
} from "@/gap";
import type {
  GapArchetype,
  GapAuditRecord,
  GapCandidatePlan,
  GapFilterMode,
  GapMarketFamily,
  GapMicrostructure,
  GapQuoteValuation,
  GapSymbolCapabilities,
} from "@/gap";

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

interface CachedGapQuote {
  plan: GapCandidatePlan;
  quote: Quote;
  valuation: GapQuoteValuation;
  fetchedAt: number;
}

interface OpenGapTicket {
  contractId: number;
  watchId: string;
  symbol: string;
  archetype: GapArchetype;
  plan: GapCandidatePlan;
  valuation: GapQuoteValuation;
  entrySpot: number;
  currentSpot: number;
  buyPrice: number;
  payout: number;
  bidPrice: number;
  peakBidPrice: number;
  isValidToSell: boolean;
  isSold: boolean;
  sellInFlight: boolean;
  earlyExitReason: string | null;
  remainingTicks: number;
  remainingSeconds: number;
  ticksElapsed: number;
  openedAt: number;
}

interface GapMatrixRow {
  symbol: string;
  label: string;
  family: GapMarketFamily;
  samples: number;
  ready: boolean;
  spot: number | null;
  pipSize: number;
  micro: GapMicrostructure | null;
  plan: GapCandidatePlan | null;
  valuation: GapQuoteValuation | null;
  quoteAgeMs: number | null;
  statusNote: string | null;
}

interface ParsedOpenContractFrame {
  contractId: number;
  buyPrice: number;
  payout: number;
  bidPrice: number;
  sellPrice: number | null;
  profit: number | null;
  currentSpot: number | null;
  entrySpot: number | null;
  tickCount: number | null;
  ticksStreamedCount: number | null;
  dateExpiry: number | null;
  currentSpotTime: number | null;
  isValidToSell: boolean;
  isSold: boolean;
}

function parseOpenContractFrame(raw: unknown): ParsedOpenContractFrame | null {
  if (typeof raw !== "object" || raw === null) return null;
  const root = raw as Record<string, unknown>;
  const poc =
    typeof root.proposal_open_contract === "object" && root.proposal_open_contract !== null
      ? (root.proposal_open_contract as Record<string, unknown>)
      : root;

  const toNum = (v: unknown, fb = NaN): number => {
    if (typeof v === "number") return Number.isFinite(v) ? v : fb;
    if (typeof v === "string" && v.trim() !== "") {
      const p = Number(v);
      return Number.isFinite(p) ? p : fb;
    }
    return fb;
  };

  const contractId = Math.trunc(toNum(poc.contract_id, 0));
  if (contractId <= 0) return null;

  const status = typeof poc.status === "string" ? poc.status.toLowerCase() : "";
  const isSold =
    poc.is_sold === 1 ||
    poc.is_sold === true ||
    poc.is_sold === "1" ||
    status === "sold" ||
    status === "won" ||
    status === "lost";

  const isValidToSell =
    !isSold && (poc.is_valid_to_sell === 1 || poc.is_valid_to_sell === true || poc.is_valid_to_sell === "1");

  const buyPrice = toNum(poc.buy_price, 0);
  const payout = toNum(poc.payout, 0);
  const bidPrice = toNum(poc.bid_price, buyPrice);
  const sellRaw = toNum(poc.sell_price, NaN);
  const profitRaw = toNum(poc.profit, NaN);
  const currentSpot = toNum(poc.current_spot, NaN);
  const entrySpot = toNum(poc.entry_spot ?? poc.entry_tick, NaN);
  const tickCount = toNum(poc.tick_count, NaN);
  const tickStream = Array.isArray(poc.tick_stream) ? poc.tick_stream.length : NaN;
  const dateExpiry = toNum(poc.date_expiry, NaN);
  const currentSpotTime = toNum(poc.current_spot_time, NaN);

  return {
    contractId,
    buyPrice,
    payout,
    bidPrice,
    sellPrice: Number.isFinite(sellRaw) && sellRaw >= 0 ? sellRaw : null,
    profit: Number.isFinite(profitRaw) ? profitRaw : null,
    currentSpot: Number.isFinite(currentSpot) && currentSpot > 0 ? currentSpot : null,
    entrySpot: Number.isFinite(entrySpot) && entrySpot > 0 ? entrySpot : null,
    tickCount: Number.isFinite(tickCount) && tickCount > 0 ? Math.trunc(tickCount) : null,
    ticksStreamedCount: Number.isFinite(tickStream) ? tickStream : null,
    dateExpiry: Number.isFinite(dateExpiry) && dateExpiry > 0 ? dateExpiry : null,
    currentSpotTime: Number.isFinite(currentSpotTime) && currentSpotTime > 0 ? currentSpotTime : null,
    isValidToSell,
    isSold,
  };
}

function extractMinBarrierFromError(msg: string): number | null {
  const m = /(?:at least|minimum(?:\s+barrier)?(?:\s+is)?|more than)\s*[+-]?(\d+(?:\.\d+)?)/i.exec(msg);
  if (!m) return null;
  const parsed = Number.parseFloat(m[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function isBenignResaleError(msg: string): boolean {
  return /already sold|expired|not found among your open|resale.*not offered|invalid.*sell/i.test(msg);
}

function mergeTickHistory(existing: readonly Tick[], incoming: readonly Tick[]): Tick[] {
  const byEpoch = new Map<number, Tick>();
  const unindexed: Tick[] = [];
  for (const t of [...existing, ...incoming]) {
    if (!Number.isFinite(t.quote) || t.quote <= 0) continue;
    if (Number.isFinite(t.epoch) && t.epoch > 0) byEpoch.set(t.epoch, t);
    else unindexed.push(t);
  }
  return [...byEpoch.values()]
    .sort((a, b) => a.epoch - b.epoch)
    .concat(unindexed)
    .slice(-140);
}

function initialMatrixRows(): GapMatrixRow[] {
  return GAP_UNIVERSE.map((m) => ({
    symbol: m.symbol,
    label: m.label,
    family: m.family,
    samples: 0,
    ready: false,
    spot: null,
    pipSize: m.defaultPip,
    micro: null,
    plan: null,
    valuation: null,
    quoteAgeMs: null,
    statusNote: null,
  }));
}

export default function GapEnginePage(props: Props): ReactElement {
  const {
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
  } = props;

  // 1. ALL useRef declarations strictly hoisted at the top (zero stale closures / zero TDZ)
  const aliveRef = useRef<boolean>(true);
  const connectedRef = useRef<boolean>(connected);
  const accountIdRef = useRef<string>(accountId);
  const accountKindRef = useRef<string>(accountKind);
  const currencyRef = useRef<string>(currency || "USD");

  const armedRef = useRef<boolean>(false);
  const realConfirmedRef = useRef<boolean>(false);
  const executingLockRef = useRef<boolean>(false);
  const cooldownUntilRef = useRef<number>(0);

  const baseStakeRef = useRef<number>(GAP_BASE_STAKE);
  const profitScalingRef = useRef<boolean>(true);
  const sessionRatchetRef = useRef<boolean>(true);
  const sessionPeakPnlRef = useRef<number>(0);
  const ratchetAnchorPnlRef = useRef<number>(0);
  const filterModeRef = useRef<GapFilterMode>("all");
  const minEvPctRef = useRef<number>(GAP_DEFAULT_MIN_EV);
  const harvestTargetPctRef = useRef<number>(GAP_DEFAULT_HARVEST_PCT);
  const stopLossUsdRef = useRef<number>(GAP_DEFAULT_STOP_LOSS);
  const takeProfitUsdRef = useRef<number>(GAP_DEFAULT_TAKE_PROFIT);

  const historiesRef = useRef<Map<string, Tick[]>>(new Map());
  const microsRef = useRef<Map<string, GapMicrostructure>>(new Map());
  const capsRef = useRef<Map<string, GapSymbolCapabilities>>(new Map());
  const capsLoadingRef = useRef<Set<string>>(new Set());
  const plansRef = useRef<Map<string, GapCandidatePlan>>(new Map());
  const quotesRef = useRef<Map<string, CachedGapQuote>>(new Map());
  const minBarrierFloorRef = useRef<Map<string, number>>(new Map());
  const barrierScaleRef = useRef<Map<string, number>>(new Map());
  const horizonTierRef = useRef<Map<string, number>>(new Map());
  const spotOnlyJumpRef = useRef<Set<string>>(new Set());
  const notesRef = useRef<Map<string, string>>(new Map());
  const subIdsRef = useRef<Map<string, string>>(new Map());
  const streamGenRef = useRef<number>(0);
  const staggerTimersRef = useRef<number[]>([]);
  const quoteBusyRef = useRef<boolean>(false);
  const quoteCursorRef = useRef<number>(0);

  const openTicketsRef = useRef<Map<number, OpenGapTicket>>(new Map());
  const settledIdsRef = useRef<Set<number>>(new Set());
  const settledProfitsRef = useRef<number[]>([]);
  const regimeOutcomeRef = useRef<Record<GapArchetype, { wins: number; trials: number }>>({
    surface_iv_gap: { wins: 0, trials: 0 },
    jump_skew_gap: { wins: 0, trials: 0 },
    expansion_gamma_gap: { wins: 0, trials: 0 },
  });
  const auditCounterRef = useRef<number>(0);

  // 2. React UI State
  const [armed, setArmed] = useState<boolean>(false);
  const [realConfirmed, setRealConfirmed] = useState<boolean>(false);
  const [realModalOpen, setRealModalOpen] = useState<boolean>(false);
  const [realConfirmInput, setRealConfirmInput] = useState<string>("");

  const [baseStake, setBaseStake] = useState<number>(GAP_BASE_STAKE);
  const [profitScaling, setProfitScaling] = useState<boolean>(true);
  const [sessionRatchet, setSessionRatchet] = useState<boolean>(true);
  const [sessionPeakPnl, setSessionPeakPnl] = useState<number>(0);
  const [ratchetAnchorPnl, setRatchetAnchorPnl] = useState<number>(0);
  const [filterMode, setFilterMode] = useState<GapFilterMode>("all");
  const [minEvPct, setMinEvPct] = useState<number>(GAP_DEFAULT_MIN_EV);
  const [harvestTargetPct, setHarvestTargetPct] = useState<number>(GAP_DEFAULT_HARVEST_PCT);
  const [stopLossUsd, setStopLossUsd] = useState<number>(GAP_DEFAULT_STOP_LOSS);
  const [takeProfitUsd, setTakeProfitUsd] = useState<number>(GAP_DEFAULT_TAKE_PROFIT);

  const [rows, setRows] = useState<GapMatrixRow[]>(() => initialMatrixRows());
  const [focusedSymbol, setFocusedSymbol] = useState<string>("1HZ100V");
  const [openTickets, setOpenTickets] = useState<OpenGapTicket[]>([]);
  const [settledProfits, setSettledProfits] = useState<number[]>([]);
  const [auditLogs, setAuditLogs] = useState<GapAuditRecord[]>([]);
  const [phaseText, setPhaseText] = useState<string>(
    "Paused — warming 10-symbol Volatility & Jump Tri-Gap manifold.",
  );
  const [breakerAlert, setBreakerAlert] = useState<string | null>(null);
  const [showMathSpec, setShowMathSpec] = useState<boolean>(false);

  // Synchronously mirror UI controls into refs on every render
  connectedRef.current = connected;
  accountIdRef.current = accountId;
  accountKindRef.current = accountKind;
  currencyRef.current = currency || "USD";
  armedRef.current = armed;
  realConfirmedRef.current = realConfirmed;
  baseStakeRef.current = clampGap(baseStake, GAP_BASE_STAKE, GAP_MAX_LOSS_CAP);
  profitScalingRef.current = profitScaling;
  sessionRatchetRef.current = sessionRatchet;
  filterModeRef.current = filterMode;
  minEvPctRef.current = Math.max(GAP_MIN_EV_HARD_FLOOR, minEvPct);
  harvestTargetPctRef.current = clampGap(harvestTargetPct, 60, 90);
  stopLossUsdRef.current = Math.max(0.35, stopLossUsd);
  takeProfitUsdRef.current = Math.max(0.35, takeProfitUsd);

  const sessionMetrics = useMemo(() => computeGapSessionMetrics(settledProfits), [settledProfits]);

  const currentStakeDecision = useMemo(
    () =>
      sizeGapProtectedStake({
        sessionNetPnl: sessionMetrics.netPnl,
        baseStake,
        profitScalingEnabled: profitScaling,
      }),
    [baseStake, profitScaling, sessionMetrics.netPnl],
  );

  const pushAudit = useCallback((entry: Omit<GapAuditRecord, "id" | "timestampIso">) => {
    auditCounterRef.current += 1;
    const record: GapAuditRecord = {
      ...entry,
      id: auditCounterRef.current,
      timestampIso: new Date().toISOString(),
    };
    setAuditLogs((prev) => [record, ...prev].slice(0, 250));
  }, []);

  const syncOpenTicketsState = useCallback(() => {
    setOpenTickets(Array.from(openTicketsRef.current.values()));
  }, []);

  const publishMatrixRows = useCallback(() => {
    const now = Date.now();
    const nextRows: GapMatrixRow[] = GAP_UNIVERSE.map((m) => {
      const micro = microsRef.current.get(m.symbol) ?? null;
      const caps = capsRef.current.get(m.symbol);
      const plan = plansRef.current.get(m.symbol) ?? null;
      const cached = quotesRef.current.get(m.symbol) ?? null;
      const modeNow = filterModeRef.current;
      const quoteFresh =
        cached !== null &&
        plan !== null &&
        now - cached.fetchedAt <= GAP_QUOTE_TTL_MS &&
        (modeNow === "all" || cached.plan.archetype === modeNow);
      return {
        symbol: m.symbol,
        label: m.label,
        family: m.family,
        samples: micro?.samples ?? 0,
        ready: micro?.ready ?? false,
        spot: micro && micro.spot > 0 ? micro.spot : null,
        pipSize: caps?.pipSize ?? m.defaultPip,
        micro,
        plan: quoteFresh ? cached.plan : plan,
        valuation: quoteFresh ? cached.valuation : null,
        quoteAgeMs: quoteFresh ? now - cached.fetchedAt : null,
        statusNote: notesRef.current.get(m.symbol) ?? null,
      };
    });
    setRows(nextRows);
  }, []);

  const recomputeSymbolPlan = useCallback(
    (symbol: string) => {
      const history = historiesRef.current.get(symbol) ?? [];
      const micro = estimateGapMicrostructure(history, symbol, GAP_PRIOR_PSEUDO_OBS);
      microsRef.current.set(symbol, micro);
      const caps = capsRef.current.get(symbol);
      if (!micro.ready || !caps) {
        plansRef.current.delete(symbol);
        return;
      }

      const netPnlNow = settledProfitsRef.current.reduce((a, b) => a + b, 0);
      const stakeDec = sizeGapProtectedStake({
        sessionNetPnl: netPnlNow,
        baseStake: baseStakeRef.current,
        minSymbolStake: caps.minStake,
        profitScalingEnabled: profitScalingRef.current,
      });

      const effectiveCaps =
        spotOnlyJumpRef.current.has(symbol) && caps.plainCallPutSec
          ? { ...caps, notouchSec: null, barrierCallPutSec: null, onetouchSec: null }
          : caps;

      const plan = buildGapCandidatePlan({
        micro,
        caps: effectiveCaps,
        stake: stakeDec.stake,
        filterMode: filterModeRef.current,
        minBarrierFloor: minBarrierFloorRef.current.get(symbol),
        barrierScale: barrierScaleRef.current.get(symbol),
        horizonTier: horizonTierRef.current.get(symbol) ?? 0,
      });

      if (plan) {
        plansRef.current.set(symbol, plan);
      } else {
        plansRef.current.delete(symbol);
      }
    },
    [],
  );

  // Recompute candidate plans whenever filter / stake settings change
  useEffect(() => {
    for (const sym of GAP_SYMBOLS) {
      recomputeSymbolPlan(sym);
      const nextPlan = plansRef.current.get(sym);
      const cached = quotesRef.current.get(sym);
      if (!nextPlan || (cached && filterMode !== "all" && cached.plan.archetype !== filterMode)) {
        quotesRef.current.delete(sym);
      }
    }
    publishMatrixRows();
  }, [baseStake, filterMode, minEvPct, profitScaling, publishMatrixRows, recomputeSymbolPlan]);

  // Quote with two-way barrier + horizon escalation hygiene so NOTOUCH, JD*, and ONETOUCH all hit sweet-spot payouts
  const fetchHygieneGapQuote = useCallback(
    async (basePlan: GapCandidatePlan): Promise<CachedGapQuote | null> => {
      const session = sessionRef.current;
      if (!session || !connectedRef.current) return null;

      const evaluateCandidate = async (candidate: GapCandidatePlan): Promise<CachedGapQuote> => {
        const regimeStat = regimeOutcomeRef.current[candidate.archetype];
        const req: QuoteRequest = {
          symbol: candidate.symbol,
          contract: candidate.contractType,
          barrier: candidate.barrier,
          duration: candidate.duration,
          durationUnit: candidate.durationUnit,
          stake: candidate.stake,
          currency: currencyRef.current,
        };
        const quote = await session.quote(req);
        const valuation = evaluateGapQuote({
          plan: candidate,
          quote,
          regimeWins: regimeStat.wins,
          regimeTrials: regimeStat.trials,
          minEvPct: minEvPctRef.current,
          priorWeight: GAP_PRIOR_PSEUDO_OBS,
        });
        return {
          plan: candidate,
          quote,
          valuation,
          fetchedAt: Date.now(),
        };
      };

      const escalateThinNotouch = async (initial: CachedGapQuote): Promise<CachedGapQuote> => {
        if (
          initial.plan.contractType !== "NOTOUCH" ||
          initial.plan.family === "jump" ||
          (initial.valuation.netMultiple >= 1.18 && initial.valuation.maxNetProfit >= 0.06)
        ) {
          return initial;
        }
        // Broker minimum barrier forced NOTOUCH too far OTM on short ticks ($0.37-$0.40 payout):
        // step up horizon tier (8t -> 10t -> 15s -> 20s -> 30s) so sqrt(T) brings payout into 1.22x-1.55x!
        const micro = microsRef.current.get(initial.plan.symbol);
        const caps = capsRef.current.get(initial.plan.symbol);
        if (!micro || !caps) return initial;

        let curBest = initial;
        const startTier = horizonTierRef.current.get(initial.plan.symbol) ?? 0;
        for (let nextTier = startTier + 1; nextTier <= 4; nextTier += 1) {
          const steppedPlan = buildGapCandidatePlan({
            micro,
            caps,
            stake: initial.plan.stake,
            filterMode: "surface_iv_gap",
            minBarrierFloor: minBarrierFloorRef.current.get(initial.plan.symbol),
            barrierScale: barrierScaleRef.current.get(initial.plan.symbol),
            horizonTier: nextTier,
          });
          if (
            !steppedPlan ||
            (steppedPlan.duration === curBest.plan.duration &&
              steppedPlan.durationUnit === curBest.plan.durationUnit)
          ) {
            continue;
          }
          try {
            const steppedQuote = await evaluateCandidate(steppedPlan);
            horizonTierRef.current.set(initial.plan.symbol, nextTier);
            plansRef.current.set(initial.plan.symbol, steppedPlan);
            curBest = steppedQuote;
            if (steppedQuote.valuation.netMultiple >= 1.18 && steppedQuote.valuation.maxNetProfit >= 0.06) {
              break;
            }
          } catch {
            break;
          }
        }
        return curBest;
      };

      let result: CachedGapQuote | null = null;

      try {
        const first = await evaluateCandidate(basePlan);
        result = await escalateThinNotouch(first);
        notesRef.current.delete(basePlan.symbol);
      } catch (err) {
        if (isRateLimit(err)) return null;
        const msg = err instanceof Error ? err.message : String(err);

        // Self-heal JD10–JD100 if Deriv rejects any barrier on Jump indices ("Invalid barrier."):
        // permanently switch that symbol to barrierless 15s resellable CALL/PUT and quote immediately!
        if (basePlan.family === "jump" && /invalid barrier|barrier.*not allowed|barrier/i.test(msg)) {
          spotOnlyJumpRef.current.add(basePlan.symbol);
          const micro = microsRef.current.get(basePlan.symbol);
          const rawCaps = capsRef.current.get(basePlan.symbol);
          if (micro && rawCaps) {
            const safePlain = rawCaps.plainCallPutSec ?? {
              unit: "s" as const,
              min: 15,
              max: 300,
              defaultBarrierOffset: 0,
            };
            const spotCaps: GapSymbolCapabilities = {
              ...rawCaps,
              notouchSec: null,
              barrierCallPutSec: null,
              onetouchSec: null,
              plainCallPutSec: safePlain,
            };
            capsRef.current.set(basePlan.symbol, spotCaps);
            const fallbackPlan = buildGapCandidatePlan({
              micro,
              caps: spotCaps,
              stake: basePlan.stake,
              filterMode: filterModeRef.current === "surface_iv_gap" ? "all" : filterModeRef.current,
            });
            if (fallbackPlan) {
              try {
                plansRef.current.set(basePlan.symbol, fallbackPlan);
                result = await evaluateCandidate(fallbackPlan);
                notesRef.current.delete(basePlan.symbol);
              } catch (spotErr) {
                const spotMsg = spotErr instanceof Error ? spotErr.message : String(spotErr);
                notesRef.current.set(basePlan.symbol, spotMsg.slice(0, 72));
                return null;
              }
            }
          }
          if (result) return result;
        }

        const minHint = extractMinBarrierFromError(msg);
        if (basePlan.barrierSign !== null) {
          const raisedOffset =
            minHint !== null
              ? Math.max(minHint + basePlan.pipSize * 2, basePlan.barrierOffset * 1.08)
              : basePlan.barrierOffset * 1.28;
          minBarrierFloorRef.current.set(basePlan.symbol, raisedOffset);
          const widened = sanitizeGapBarrier(
            raisedOffset,
            basePlan.pipSize,
            basePlan.barrierSign,
            20,
            raisedOffset,
          );
          try {
            const recovered = await evaluateCandidate({
              ...basePlan,
              barrier: widened.barrier,
              barrierOffset: widened.offset,
            });
            result = await escalateThinNotouch(recovered);
            notesRef.current.delete(basePlan.symbol);
          } catch (retryErr) {
            const retryMsg = retryErr instanceof Error ? retryErr.message : String(retryErr);
            notesRef.current.set(basePlan.symbol, retryMsg.slice(0, 72));
            return null;
          }
        } else {
          notesRef.current.set(basePlan.symbol, msg.slice(0, 72));
          return null;
        }
      }

      // In "All Tri-Gap" mode on continuous symbols, if NOTOUCH doesn't qualify on this tick
      // while fast volatility is expanding, also evaluate Expansion ONETOUCH and keep the stronger edge
      if (
        result &&
        !result.valuation.qualifies &&
        filterModeRef.current === "all" &&
        basePlan.family !== "jump" &&
        basePlan.archetype === "surface_iv_gap"
      ) {
        const micro = microsRef.current.get(basePlan.symbol);
        const caps = capsRef.current.get(basePlan.symbol);
        if (micro && caps && micro.expansionRatio >= 1.01 && caps.onetouchTick) {
          const otPlan = buildGapCandidatePlan({
            micro,
            caps,
            stake: basePlan.stake,
            filterMode: "expansion_gamma_gap",
            minBarrierFloor: minBarrierFloorRef.current.get(basePlan.symbol),
            barrierScale: barrierScaleRef.current.get(basePlan.symbol),
          });
          if (otPlan) {
            try {
              const otQuoted = await evaluateCandidate(otPlan);
              if (otQuoted.valuation.evPct > result.valuation.evPct) {
                plansRef.current.set(basePlan.symbol, otPlan);
                result = otQuoted;
              }
            } catch {
              // Keep valid NOTOUCH quote
            }
          }
        }
      }

      return result;
    },
    [sessionRef],
  );

  // Execute a validated Gap Ticket (Auto or Manual One-Tap)
  const executeGapTicket = useCallback(
    async (symbol: string, source: "auto" | "manual") => {
      const session = sessionRef.current;
      if (!session || !connectedRef.current) {
        if (source === "manual") onConnect();
        return;
      }
      if (accountKindRef.current === "real" && !realConfirmedRef.current) {
        setRealConfirmInput("");
        setRealModalOpen(true);
        return;
      }
      if (executingLockRef.current || openTicketsRef.current.size > 0) return;
      if (source === "auto" && Date.now() < cooldownUntilRef.current) return;

      const basePlan = plansRef.current.get(symbol);
      if (!basePlan) return;

      executingLockRef.current = true;
      try {
        // Always pull or verify a fresh live proposal (<2.5s old) before buying
        const cached = quotesRef.current.get(symbol);
        const freshQuote =
          cached && Date.now() - cached.fetchedAt <= 2200 && cached.plan.stake === basePlan.stake
            ? cached
            : await fetchHygieneGapQuote(basePlan);

        if (!freshQuote) return;
        quotesRef.current.set(symbol, freshQuote);

        // Enforce strict +5.0% Net EV gate on automatic trades
        if (source === "auto" && !freshQuote.valuation.qualifies) {
          publishMatrixRows();
          return;
        }

        // Enforce hard worst-case loss cap <= $0.70
        if (freshQuote.quote.ask > GAP_MAX_LOSS_CAP + 1e-6) {
          onNotice(`Blocked: ask $${freshQuote.quote.ask.toFixed(2)} exceeds $0.70 Principal Shield cap.`, "bad");
          return;
        }

        pushAudit({
          event: "SIGNAL",
          symbol,
          archetype: GAP_ARCHETYPE_LABEL[freshQuote.plan.archetype],
          contractType: freshQuote.plan.contractType,
          durationLabel: `${freshQuote.plan.duration}${freshQuote.plan.durationUnit}`,
          barrier: freshQuote.plan.barrier ?? "spot",
          stake: freshQuote.quote.ask,
          payoutOrBid: freshQuote.quote.payout,
          profit: 0,
          evPct: freshQuote.valuation.evPct,
          volGapPct: freshQuote.valuation.volGapPct,
          note: `${source.toUpperCase()} trigger — ${freshQuote.plan.rationale}`,
        });

        setPhaseText(
          `Dispatching ${freshQuote.plan.contractType} ${symbol} (${freshQuote.plan.duration}${freshQuote.plan.durationUnit}, EV +${freshQuote.valuation.evPct.toFixed(1)}%)…`,
        );

        const contractId = await session.buy(freshQuote.quote.id, freshQuote.quote.ask);
        const watchId = await session.watch(contractId);

        const ticket: OpenGapTicket = {
          contractId,
          watchId,
          symbol,
          archetype: freshQuote.plan.archetype,
          plan: freshQuote.plan,
          valuation: freshQuote.valuation,
          entrySpot: freshQuote.plan.spot,
          currentSpot: freshQuote.plan.spot,
          buyPrice: freshQuote.quote.ask,
          payout: freshQuote.quote.payout,
          bidPrice: freshQuote.quote.ask,
          peakBidPrice: freshQuote.quote.ask,
          isValidToSell: false,
          isSold: false,
          sellInFlight: false,
          earlyExitReason: null,
          remainingTicks: freshQuote.plan.durationUnit === "t" ? freshQuote.plan.duration : 99,
          remainingSeconds: freshQuote.plan.horizonSeconds,
          ticksElapsed: 0,
          openedAt: Date.now(),
        };

        openTicketsRef.current.set(contractId, ticket);
        setFocusedSymbol(symbol);
        syncOpenTicketsState();

        pushAudit({
          event: "OPEN",
          symbol,
          archetype: GAP_ARCHETYPE_LABEL[ticket.archetype],
          contractType: ticket.plan.contractType,
          durationLabel: `${ticket.plan.duration}${ticket.plan.durationUnit}`,
          barrier: ticket.plan.barrier ?? "spot",
          stake: ticket.buyPrice,
          payoutOrBid: ticket.payout,
          profit: 0,
          evPct: ticket.valuation.evPct,
          volGapPct: ticket.valuation.volGapPct,
          note: `Contract #${contractId} opened ($${ticket.buyPrice.toFixed(2)} -> $${ticket.payout.toFixed(2)}).`,
        });

        setPhaseText(`Active Contract #${contractId} on ${symbol} — monitoring mid-flight theta harvest…`);
      } catch (err) {
        if (!isRateLimit(err)) {
          const msg = err instanceof Error ? err.message : String(err);
          notesRef.current.set(symbol, msg.slice(0, 72));
          if (source === "manual") onNotice(msg, "bad");
        }
      } finally {
        executingLockRef.current = false;
        publishMatrixRows();
      }
    },
    [fetchHygieneGapQuote, onConnect, onNotice, publishMatrixRows, pushAudit, sessionRef, syncOpenTicketsState],
  );

  // Proposal_open_contract listener: Active Mid-Flight Exit Harvester + Settlement Accounting
  const handleContractUpdate = useCallback(
    (rawPayload: unknown) => {
      const frame = parseOpenContractFrame(rawPayload);
      if (!frame) return;
      const ticket = openTicketsRef.current.get(frame.contractId);
      if (!ticket) return;

      const session = sessionRef.current;
      const buyPrice = frame.buyPrice > 0 ? frame.buyPrice : ticket.buyPrice;
      const payout = frame.payout > 0 ? frame.payout : ticket.payout;
      const bidPrice = frame.bidPrice >= 0 ? frame.bidPrice : ticket.bidPrice;
      const peakBidPrice = Math.max(ticket.peakBidPrice, bidPrice);
      const entrySpot = frame.entrySpot ?? ticket.entrySpot;
      const currentSpot = frame.currentSpot ?? microsRef.current.get(ticket.symbol)?.spot ?? ticket.currentSpot;

      let remainingTicks = ticket.remainingTicks;
      if (ticket.plan.durationUnit === "t") {
        const totalTicks = frame.tickCount ?? ticket.plan.duration;
        const streamed =
          frame.ticksStreamedCount !== null ? frame.ticksStreamedCount : ticket.ticksElapsed;
        remainingTicks = Math.max(0, totalTicks - streamed);
      }

      let remainingSeconds = ticket.remainingSeconds;
      if (frame.dateExpiry !== null) {
        const nowEpoch = frame.currentSpotTime ?? Math.floor(Date.now() / 1000);
        remainingSeconds = Math.max(0, frame.dateExpiry - nowEpoch);
      } else {
        const elapsedSec = (Date.now() - ticket.openedAt) / 1000;
        remainingSeconds = Math.max(0, ticket.plan.horizonSeconds - elapsedSec);
      }

      const updated: OpenGapTicket = {
        ...ticket,
        buyPrice,
        payout,
        bidPrice,
        peakBidPrice,
        entrySpot,
        currentSpot,
        isValidToSell: frame.isValidToSell,
        isSold: frame.isSold,
        remainingTicks,
        remainingSeconds,
      };

      // Settlement handling
      if (frame.isSold) {
        if (settledIdsRef.current.has(frame.contractId)) return;
        settledIdsRef.current.add(frame.contractId);
        openTicketsRef.current.delete(frame.contractId);
        if (updated.watchId && session) {
          void session.forget(updated.watchId).catch(() => undefined);
        }

        const settledCash = frame.sellPrice !== null ? frame.sellPrice : bidPrice;
        const netProfit =
          frame.profit !== null ? round2(frame.profit) : round2(settledCash - buyPrice);

        settledProfitsRef.current = [...settledProfitsRef.current, netProfit];
        setSettledProfits(settledProfitsRef.current.slice());

        const reg = regimeOutcomeRef.current[updated.archetype];
        reg.trials += 1;
        if (netProfit > 0) reg.wins += 1;

        const metricsAfter = computeGapSessionMetrics(settledProfitsRef.current);
        if (metricsAfter.netPnl > sessionPeakPnlRef.current) {
          sessionPeakPnlRef.current = metricsAfter.netPnl;
          setSessionPeakPnl(metricsAfter.netPnl);
        }
        cooldownUntilRef.current = Date.now() + GAP_COOLDOWN_MS;

        pushAudit({
          event: updated.earlyExitReason ? "EARLY_HARVEST" : "SETTLED",
          symbol: updated.symbol,
          archetype: GAP_ARCHETYPE_LABEL[updated.archetype],
          contractType: updated.plan.contractType,
          durationLabel: `${updated.plan.duration}${updated.plan.durationUnit}`,
          barrier: updated.plan.barrier ?? "spot",
          stake: buyPrice,
          payoutOrBid: settledCash,
          profit: netProfit,
          evPct: updated.valuation.evPct,
          volGapPct: updated.valuation.volGapPct,
          note: updated.earlyExitReason
            ? `${updated.earlyExitReason} (Settled ${netProfit >= 0 ? "+" : ""}$${netProfit.toFixed(2)})`
            : `Expiry settled ${netProfit >= 0 ? "+" : ""}$${netProfit.toFixed(2)}.`,
        });

        // Recompute plans immediately (snaps stake back to $0.35 if netPnl <= $0.00!)
        for (const sym of GAP_SYMBOLS) {
          recomputeSymbolPlan(sym);
        }
        syncOpenTicketsState();
        publishMatrixRows();

        // Check Session Profit-Bank High-Water-Mark Ratchet (never caps rising runs to +$1.20+; locks pullback floor!)
        const settledRatchetFloor = sessionRatchetRef.current
          ? computeSessionRatchetFloor(sessionPeakPnlRef.current, ratchetAnchorPnlRef.current)
          : null;
        if (armedRef.current && settledRatchetFloor !== null && metricsAfter.netPnl <= settledRatchetFloor) {
          const ratchetMsg = `Session Profit Ratchet banked ${metricsAfter.netPnl >= 0 ? "+" : ""}$${metricsAfter.netPnl.toFixed(2)} ${currencyRef.current} from +$${sessionPeakPnlRef.current.toFixed(2)} peak (floor +$${settledRatchetFloor.toFixed(2)}). Re-arm anytime to start a new run.`;
          armedRef.current = false;
          setArmed(false);
          setBreakerAlert(ratchetMsg);
          setPhaseText("Paused — Session Profit Ratchet banked green session.");
          pushAudit({
            event: "BREAKER",
            symbol: "ALL",
            archetype: "Profit Ratchet",
            contractType: "-",
            durationLabel: "-",
            barrier: "-",
            stake: 0,
            payoutOrBid: 0,
            profit: metricsAfter.netPnl,
            evPct: 0,
            volGapPct: 0,
            note: ratchetMsg,
          });
          return;
        }

        // Check Session Stop-Loss & Take-Profit Circuit Breakers
        if (metricsAfter.netPnl <= -Math.abs(stopLossUsdRef.current)) {
          const alertMsg = `Session Stop-Loss circuit breaker tripped (${metricsAfter.netPnl.toFixed(2)} ${currencyRef.current} <= -${stopLossUsdRef.current.toFixed(2)}). Auto-execution disarmed.`;
          armedRef.current = false;
          setArmed(false);
          setBreakerAlert(alertMsg);
          setPhaseText("Paused — Session Stop-Loss circuit breaker tripped.");
          pushAudit({
            event: "BREAKER",
            symbol: "ALL",
            archetype: "Risk Governor",
            contractType: "-",
            durationLabel: "-",
            barrier: "-",
            stake: 0,
            payoutOrBid: 0,
            profit: metricsAfter.netPnl,
            evPct: 0,
            volGapPct: 0,
            note: alertMsg,
          });
          return;
        }

        if (metricsAfter.netPnl >= Math.abs(takeProfitUsdRef.current)) {
          const alertMsg = `Session Take-Profit target achieved (+${metricsAfter.netPnl.toFixed(2)} ${currencyRef.current} >= +${takeProfitUsdRef.current.toFixed(2)}). Auto-execution disarmed.`;
          armedRef.current = false;
          setArmed(false);
          setBreakerAlert(alertMsg);
          setPhaseText("Paused — Session Take-Profit target locked.");
          pushAudit({
            event: "BREAKER",
            symbol: "ALL",
            archetype: "Risk Governor",
            contractType: "-",
            durationLabel: "-",
            barrier: "-",
            stake: 0,
            payoutOrBid: 0,
            profit: metricsAfter.netPnl,
            evPct: 0,
            volGapPct: 0,
            note: alertMsg,
          });
          return;
        }

        setPhaseText(
          armedRef.current
            ? `Settled ${netProfit >= 0 ? "+" : ""}$${netProfit.toFixed(2)} — scanning 10 markets for next >= +${minEvPctRef.current.toFixed(1)}% EV gap…`
            : `Settled ${netProfit >= 0 ? "+" : ""}$${netProfit.toFixed(2)} — ready.`,
        );
        return;
      }

      // Live MTM Session Profit-Bank Ratchet check (protects +$0.40+ session peaks mid-flight without capping +$1.20+ runners)
      const realizedSoFar = settledProfitsRef.current.reduce((a, b) => a + b, 0);
      const liveTotalSessionPnl = round2(realizedSoFar + (bidPrice - buyPrice));
      if (liveTotalSessionPnl > sessionPeakPnlRef.current) {
        sessionPeakPnlRef.current = liveTotalSessionPnl;
        setSessionPeakPnl(liveTotalSessionPnl);
      }
      const liveSessionFloor = sessionRatchetRef.current
        ? computeSessionRatchetFloor(sessionPeakPnlRef.current, ratchetAnchorPnlRef.current)
        : null;
      const canSellMidFlight =
        frame.isValidToSell &&
        !updated.sellInFlight &&
        (updated.plan.durationUnit === "t" ? remainingTicks > 1 : remainingSeconds > 2);

      if (
        liveSessionFloor !== null &&
        liveTotalSessionPnl <= liveSessionFloor &&
        canSellMidFlight &&
        session
      ) {
        updated.sellInFlight = true;
        updated.earlyExitReason = `Session Ratchet locked +$${liveTotalSessionPnl.toFixed(2)} from +$${sessionPeakPnlRef.current.toFixed(2)} peak`;
        openTicketsRef.current.set(frame.contractId, updated);
        if (armedRef.current) {
          armedRef.current = false;
          setArmed(false);
          setBreakerAlert(
            `Session Profit Ratchet triggered at +$${liveTotalSessionPnl.toFixed(2)} (from +$${sessionPeakPnlRef.current.toFixed(2)} peak) — banking profit & pausing.`,
          );
        }
        syncOpenTicketsState();
        void session.sell(frame.contractId, 0).catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          if (!isBenignResaleError(msg)) onNotice(msg, "bad");
        });
        return;
      }

      // Active Mid-Flight Exit Evaluation (Uncapped Convexity Ratchet + Theta Target + Structural Invalidation + Final-Tick Guard)
      const exitDecision = evaluateGapMidFlightExit({
        contractType: updated.plan.contractType,
        duration: updated.plan.duration,
        durationUnit: updated.plan.durationUnit,
        buyPrice,
        payout,
        bidPrice,
        peakBidPrice,
        isValidToSell: frame.isValidToSell,
        isSold: frame.isSold,
        sellInFlight: updated.sellInFlight,
        remainingTicks,
        remainingSeconds,
        entrySpot,
        currentSpot,
        barrierOffset: updated.plan.barrierOffset,
        barrierSign: updated.plan.barrierSign,
        targetHarvestPct: harvestTargetPctRef.current,
      });

      if (exitDecision.shouldSell && session) {
        updated.sellInFlight = true;
        updated.earlyExitReason = exitDecision.reason;
        openTicketsRef.current.set(frame.contractId, updated);
        syncOpenTicketsState();

        void session.sell(frame.contractId, 0).catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          const cur = openTicketsRef.current.get(frame.contractId);
          if (cur) {
            cur.sellInFlight = false;
            openTicketsRef.current.set(frame.contractId, cur);
            syncOpenTicketsState();
          }
          if (!isBenignResaleError(msg)) {
            onNotice(msg, "bad");
          }
        });
        return;
      }

      openTicketsRef.current.set(frame.contractId, updated);
      syncOpenTicketsState();
    },
    [onNotice, publishMatrixRows, pushAudit, recomputeSymbolPlan, sessionRef, syncOpenTicketsState],
  );

  useEffect(() => {
    bindContractListener(handleContractUpdate);
    return () => bindContractListener(null);
  }, [bindContractListener, handleContractUpdate]);

  // Manual early harvest on an active ticket (respects Final-Tick Guard)
  const handleManualHarvestTicket = useCallback(
    (contractId: number) => {
      const session = sessionRef.current;
      const ticket = openTicketsRef.current.get(contractId);
      if (!session || !ticket || ticket.isSold || ticket.sellInFlight) return;
      if (
        !ticket.isValidToSell ||
        (ticket.plan.durationUnit === "t" && ticket.remainingTicks <= 1) ||
        (ticket.plan.durationUnit !== "t" && ticket.remainingSeconds <= 2)
      ) {
        onNotice("Final-Tick / Resale Guard active — holding contract into settlement.", "bad");
        return;
      }
      ticket.sellInFlight = true;
      ticket.earlyExitReason = "Manual Operator Early Harvest";
      openTicketsRef.current.set(contractId, ticket);
      syncOpenTicketsState();
      void session.sell(contractId, 0).catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (!isBenignResaleError(msg)) onNotice(msg, "bad");
      });
    },
    [onNotice, sessionRef, syncOpenTicketsState],
  );

  // FLATTEN ALL Emergency Exit Button
  const handleFlattenAll = useCallback(() => {
    armedRef.current = false;
    setArmed(false);
    const session = sessionRef.current;
    let flattened = 0;

    for (const [cid, ticket] of openTicketsRef.current.entries()) {
      if (ticket.isSold || ticket.sellInFlight) continue;
      // Always honor Final-Tick & is_valid_to_sell guard so Deriv never throws unhandled rejections
      const safeToSell =
        ticket.isValidToSell &&
        (ticket.plan.durationUnit === "t" ? ticket.remainingTicks > 1 : ticket.remainingSeconds > 2);
      if (safeToSell && session) {
        ticket.sellInFlight = true;
        ticket.earlyExitReason = "FLATTEN ALL emergency exit";
        openTicketsRef.current.set(cid, ticket);
        flattened += 1;
        void session.sell(cid, 0).catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          if (!isBenignResaleError(msg)) onNotice(msg, "bad");
        });
      }
    }

    syncOpenTicketsState();
    setPhaseText(
      flattened > 0
        ? `FLATTEN ALL: Disarmed auto-exec & dispatched market sell on ${flattened} live ticket(s).`
        : "FLATTEN ALL: Auto-execution disarmed immediately.",
    );
    pushAudit({
      event: "FLATTEN",
      symbol: "ALL",
      archetype: "Operator Emergency",
      contractType: "-",
      durationLabel: "-",
      barrier: "-",
      stake: 0,
      payoutOrBid: 0,
      profit: 0,
      evPct: 0,
      volGapPct: 0,
      note: `Operator triggered FLATTEN ALL (${flattened} eligible open ticket(s) sold).`,
    });
  }, [onNotice, pushAudit, sessionRef, syncOpenTicketsState]);

  // Concurrent 10-Symbol Seed + Tick Streaming Lifecycle
  useEffect(() => {
    const session = sessionRef.current;
    if (!connected || !session) {
      if (armedRef.current) {
        armedRef.current = false;
        setArmed(false);
        setPhaseText("Paused — Deriv connection closed.");
      }
      return;
    }

    const gen = ++streamGenRef.current;
    const prevTickAny = session.onTickAny;

    session.onTickAny = (tickSymbol: string, tick: Tick) => {
      prevTickAny?.(tickSymbol, tick);
      if (!GAP_SYMBOLS.includes(tickSymbol)) return;

      const prevHist = historiesRef.current.get(tickSymbol) ?? [];
      const nextHist = [...prevHist.slice(-139), tick];
      historiesRef.current.set(tickSymbol, nextHist);

      // Update live remainingTicks / spot on any open ticket on this symbol
      for (const [cid, openT] of openTicketsRef.current.entries()) {
        if (openT.symbol === tickSymbol && !openT.isSold) {
          const nextElapsed = openT.ticksElapsed + 1;
          const nextRem =
            openT.plan.durationUnit === "t"
              ? Math.max(0, openT.plan.duration - nextElapsed)
              : openT.remainingTicks;
          openTicketsRef.current.set(cid, {
            ...openT,
            currentSpot: tick.quote,
            ticksElapsed: nextElapsed,
            remainingTicks: nextRem,
          });
        }
      }

      recomputeSymbolPlan(tickSymbol);
      publishMatrixRows();
    };

    const seedAndSubscribeSymbol = async (sym: string) => {
      if (!aliveRef.current || gen !== streamGenRef.current) return;

      // 1. Pull contracts_for capability specification
      if (!capsRef.current.has(sym) && !capsLoadingRef.current.has(sym)) {
        capsLoadingRef.current.add(sym);
        session
          .contractsFor(sym)
          .then((offers: ContractOffer[]) => {
            if (!aliveRef.current || gen !== streamGenRef.current) return;
            const extracted = extractGapCapabilities(sym, offers);
            capsRef.current.set(sym, extracted);
            recomputeSymbolPlan(sym);
            publishMatrixRows();
          })
          .catch((err: unknown) => {
            if (!isRateLimit(err)) {
              const msg = err instanceof Error ? err.message : String(err);
              notesRef.current.set(sym, msg.slice(0, 64));
            }
          })
          .finally(() => {
            capsLoadingRef.current.delete(sym);
          });
      }

      // 2. Seed tick history so all 10 markets warm within seconds
      try {
        const hist = await session.history(sym, GAP_SEED_TICKS, "ticks");
        if (!aliveRef.current || gen !== streamGenRef.current) return;
        const existing = historiesRef.current.get(sym) ?? [];
        historiesRef.current.set(sym, mergeTickHistory(hist, existing));
        recomputeSymbolPlan(sym);
        publishMatrixRows();
      } catch {
        // Live stream will still warm within 25 ticks
      }

      // 3. Subscribe independent live tick stream
      try {
        const subId = await session.subscribeTicksFor(sym);
        if (!aliveRef.current || gen !== streamGenRef.current) {
          if (subId) void session.forget(subId).catch(() => undefined);
          return;
        }
        if (subId) subIdsRef.current.set(sym, subId);
      } catch (err) {
        if (!(err instanceof DerivError && err.code === "AlreadySubscribed")) {
          const msg = err instanceof Error ? err.message : String(err);
          notesRef.current.set(sym, msg.slice(0, 64));
        }
      }
    };

    GAP_INTERLEAVED_SYMBOLS.forEach((sym, idx) => {
      if (idx === 0) {
        void seedAndSubscribeSymbol(sym);
      } else {
        const tid = window.setTimeout(() => {
          staggerTimersRef.current = staggerTimersRef.current.filter((t) => t !== tid);
          void seedAndSubscribeSymbol(sym);
        }, idx * GAP_STAGGER_MS);
        staggerTimersRef.current.push(tid);
      }
    });

    return () => {
      streamGenRef.current += 1;
      for (const tid of staggerTimersRef.current) window.clearTimeout(tid);
      staggerTimersRef.current = [];
      session.onTickAny = prevTickAny ?? null;
      for (const subId of subIdsRef.current.values()) {
        void session.forget(subId).catch(() => undefined);
      }
      subIdsRef.current.clear();
    };
  }, [accountId, connected, publishMatrixRows, recomputeSymbolPlan, sessionRef]);

  // Round-robin Live Proposal Scanner + Auto-Execution Dispatcher
  useEffect(() => {
    if (!connected) return;

    const timer = window.setInterval(async () => {
      if (!connectedRef.current || quoteBusyRef.current || executingLockRef.current) return;
      if (openTicketsRef.current.size > 0) return;

      // Pick next warm symbol with a valid candidate plan
      const readySymbols = GAP_INTERLEAVED_SYMBOLS.filter((sym) => plansRef.current.has(sym));
      if (readySymbols.length === 0) return;

      const idx = quoteCursorRef.current % readySymbols.length;
      quoteCursorRef.current += 1;
      const targetSym = readySymbols[idx];
      const plan = plansRef.current.get(targetSym);
      if (!plan) return;

      quoteBusyRef.current = true;
      try {
        const quoted = await fetchHygieneGapQuote(plan);
        if (quoted) {
          quotesRef.current.set(targetSym, quoted);
          publishMatrixRows();
        }

        // If AUTO-EXEC is ARMED, select highest EV/sec qualifying opportunity across all fresh quotes
        if (
          armedRef.current &&
          openTicketsRef.current.size === 0 &&
          Date.now() >= cooldownUntilRef.current
        ) {
          const now = Date.now();
          let bestCandidate: CachedGapQuote | null = null;
          for (const sym of GAP_INTERLEAVED_SYMBOLS) {
            if (!plansRef.current.has(sym)) continue;
            const c = quotesRef.current.get(sym);
            if (!c || now - c.fetchedAt > GAP_QUOTE_TTL_MS) continue;
            if (filterModeRef.current !== "all" && c.plan.archetype !== filterModeRef.current) continue;
            if (!c.valuation.qualifies) continue;
            if (!bestCandidate || c.valuation.evPerSec > bestCandidate.valuation.evPerSec) {
              bestCandidate = c;
            }
          }

          if (bestCandidate) {
            await executeGapTicket(bestCandidate.plan.symbol, "auto");
          }
        }
      } finally {
        quoteBusyRef.current = false;
      }
    }, GAP_QUOTE_CYCLE_MS);

    return () => window.clearInterval(timer);
  }, [connected, executeGapTicket, fetchHygieneGapQuote, publishMatrixRows]);

  // Reset Real confirmation when switching accounts
  useEffect(() => {
    setRealConfirmed(false);
    if (armedRef.current) {
      armedRef.current = false;
      setArmed(false);
      setPhaseText("Paused — account switched.");
    }
  }, [accountId]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const handleToggleArmed = useCallback(() => {
    if (armed) {
      armedRef.current = false;
      setArmed(false);
      setPhaseText("AUTO-EXEC: PAUSED — live 10-market quote scanner remains warm.");
      return;
    }
    if (!connected) {
      onConnect();
      return;
    }
    if (accountKind === "real" && !realConfirmed) {
      setRealConfirmInput("");
      setRealModalOpen(true);
      return;
    }
    setBreakerAlert(null);
    ratchetAnchorPnlRef.current = sessionMetrics.netPnl;
    sessionPeakPnlRef.current = sessionMetrics.netPnl;
    setRatchetAnchorPnl(sessionMetrics.netPnl);
    setSessionPeakPnl(sessionMetrics.netPnl);
    armedRef.current = true;
    setArmed(true);
    setPhaseText(
      `AUTO-EXEC: ARMED — hunting >= +${minEvPctRef.current.toFixed(1)}% vig-adjusted EV gaps across 10 markets.`,
    );
  }, [accountKind, armed, connected, onConnect, realConfirmed, sessionMetrics.netPnl]);

  const handleResetLedger = useCallback(() => {
    armedRef.current = false;
    setArmed(false);
    settledProfitsRef.current = [];
    setSettledProfits([]);
    sessionPeakPnlRef.current = 0;
    ratchetAnchorPnlRef.current = 0;
    setSessionPeakPnl(0);
    setRatchetAnchorPnl(0);
    setAuditLogs([]);
    setBreakerAlert(null);
    for (const sym of GAP_SYMBOLS) recomputeSymbolPlan(sym);
    publishMatrixRows();
    setPhaseText("Session ledger reset — stake locked at $0.35 Principal Shield.");
  }, [publishMatrixRows, recomputeSymbolPlan]);

  const handleDownloadCsv = useCallback(() => {
    if (typeof window === "undefined" || auditLogs.length === 0) return;
    const csv = buildGapAuditCsv(auditLogs);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `gap-engine-audit-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }, [auditLogs]);

  const warmCount = useMemo(() => rows.filter((r) => r.ready).length, [rows]);
  const pricedCount = useMemo(() => rows.filter((r) => r.valuation !== null).length, [rows]);

  // Build state for 60fps GapManifoldCanvas
  const canvasState = useMemo<GapManifoldCanvasState | null>(() => {
    const liveTicket = openTickets[0] ?? null;
    if (liveTicket) {
      const hist = historiesRef.current.get(liveTicket.symbol) ?? [];
      const maxNet = Math.max(0.001, liveTicket.payout - liveTicket.buyPrice);
      const capturePct = ((liveTicket.bidPrice - liveTicket.buyPrice) / maxNet) * 100;
      return {
        symbol: liveTicket.symbol,
        archetype: liveTicket.archetype,
        contractType: liveTicket.plan.contractType,
        spot: liveTicket.currentSpot,
        entrySpot: liveTicket.entrySpot,
        pipSize: liveTicket.plan.pipSize,
        barrierOffset: liveTicket.plan.barrierOffset,
        barrierSign: liveTicket.plan.barrierSign,
        horizonSteps: liveTicket.plan.horizonSteps,
        duration: liveTicket.plan.duration,
        durationUnit: liveTicket.plan.durationUnit,
        sigmaImplied: liveTicket.valuation.sigmaImplied,
        sigmaRealized: liveTicket.valuation.sigmaRealized,
        pImplied: liveTicket.valuation.pImplied,
        pPosterior: liveTicket.valuation.pPosterior,
        evPct: liveTicket.valuation.evPct,
        volGapPct: liveTicket.valuation.volGapPct,
        isLiveTicket: true,
        capturePct,
        harvestTargetPct,
        recentSpots: hist.map((t) => t.quote),
      };
    }

    const row =
      rows.find((r) => r.symbol === focusedSymbol && r.plan) ??
      rows.find((r) => r.valuation?.qualifies) ??
      rows.find((r) => r.plan !== null) ??
      null;
    if (!row || !row.plan || row.spot === null) return null;

    const hist = historiesRef.current.get(row.symbol) ?? [];
    const val = row.valuation;
    return {
      symbol: row.symbol,
      archetype: row.plan.archetype,
      contractType: row.plan.contractType,
      spot: row.spot,
      entrySpot: row.spot,
      pipSize: row.pipSize,
      barrierOffset: row.plan.barrierOffset,
      barrierSign: row.plan.barrierSign,
      horizonSteps: row.plan.horizonSteps,
      duration: row.plan.duration,
      durationUnit: row.plan.durationUnit,
      sigmaImplied: val ? val.sigmaImplied : row.plan.sigmaAnchor * 1.12,
      sigmaRealized: val ? val.sigmaRealized : row.plan.sigmaShrunk,
      pImplied: val ? val.pImplied : 0.82,
      pPosterior: val ? val.pPosterior : 0.88,
      evPct: val ? val.evPct : 0,
      volGapPct: val ? val.volGapPct : 0,
      isLiveTicket: false,
      capturePct: 0,
      harvestTargetPct,
      recentSpots: hist.map((t) => t.quote),
    };
  }, [focusedSymbol, harvestTargetPct, openTickets, rows]);

  const focusedRow = useMemo(
    () => rows.find((r) => r.symbol === (canvasState?.symbol ?? focusedSymbol)) ?? rows[0],
    [canvasState?.symbol, focusedSymbol, rows],
  );

  return (
    <section className="w-full max-w-[100vw] overflow-x-hidden px-3 py-3 sm:px-5">
      <div className="mx-auto max-w-5xl space-y-3.5">
        {!connected ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200">
            <span>Connect your Deriv Options session to stream &amp; price all 10 continuous + jump markets.</span>
            <button
              type="button"
              onClick={onConnect}
              className="rounded-lg bg-emerald-400 px-3 py-1.5 font-semibold text-slate-950"
            >
              Connect Deriv
            </button>
          </div>
        ) : null}

        {/* Flagship Hero & Operator Command Deck */}
        <article className="rounded-2xl border border-slate-800 bg-slate-900/85 p-3.5 shadow-lg">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-emerald-300">
                <span className="rounded bg-emerald-500/15 px-2 py-0.5 border border-emerald-500/30">
                  Page 01 · S-Tier Flagship
                </span>
                <span className="rounded bg-sky-500/15 px-2 py-0.5 text-sky-300 border border-sky-500/30">
                  N₀=24 Bayesian + BGK Discrete Moat
                </span>
              </div>
              <h2 className="mt-1.5 text-base font-bold tracking-tight text-slate-100 sm:text-lg">
                THE STOCHASTIC TRI-GAP ENGINE
              </h2>
              <p className="mt-0.5 max-w-2xl text-[11px] leading-relaxed text-slate-400">
                Arbitrages mispricings between Deriv&apos;s continuous implied volatility surface (σ_imp) and N₀=24 Bayesian-shrunk Bipower volatility (σ_shrunk) across 1HZ10V–1HZ100V (5t–10t BGK discrete barriers) and JD10–JD100 (15s+ Merton post-shock relaxation).
              </p>
            </div>

            <div className="flex flex-col items-end gap-1 text-right text-[11px]">
              <div className="flex items-center gap-1.5">
                <select
                  aria-label="Trading account"
                  value={accountId}
                  disabled={!connected || accounts.length <= 1 || armed}
                  onChange={(e) => onAccountChange(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-200"
                >
                  {accounts.length === 0 ? <option value="">Disconnected</option> : null}
                  {accounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.id} ({acc.kind.toUpperCase()})
                    </option>
                  ))}
                </select>
                <span className="font-mono font-semibold text-slate-100">
                  {balance !== null ? `$${balance.toFixed(2)}` : "—"} {currency}
                </span>
              </div>
              <span className="text-[10px] text-slate-400">
                {warmCount}/10 warm (~{GAP_WARM_TICKS}t) · {pricedCount}/10 quoted
              </span>
            </div>
          </div>

          {/* Primary Operator Controls */}
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-800/80 pt-3">
            <button
              type="button"
              onClick={handleToggleArmed}
              className={
                "rounded-xl px-3.5 py-2 text-xs font-bold tracking-wide transition " +
                (armed
                  ? "bg-emerald-400 text-slate-950 shadow-[0_0_16px_rgba(52,211,153,0.35)]"
                  : "border border-emerald-500/50 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25")
              }
            >
              {armed ? "AUTO-EXEC: ARMED" : "AUTO-EXEC: PAUSED"}
            </button>

            <button
              type="button"
              onClick={handleFlattenAll}
              className="rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-bold tracking-wide text-white shadow hover:bg-rose-500"
            >
              FLATTEN ALL
            </button>

            <button
              type="button"
              onClick={() => setShowMathSpec((v) => !v)}
              className="rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-2 text-[11px] text-slate-300 hover:border-slate-500"
            >
              {showMathSpec ? "Hide Math Proof" : "First-Principles Math"}
            </button>

            <span className="ml-auto rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1 text-[10px] font-mono text-slate-300">
              Shield Stake: ${currentStakeDecision.stake.toFixed(2)}{" "}
              {currentStakeDecision.profitFundedUnlocked ? "(Profit-Funded ¼-Kelly)" : "(Base $0.35 Locked)"}
            </span>
          </div>

          <div role="status" className="mt-2 text-[11px] text-slate-300">
            {phaseText}
          </div>

          {breakerAlert ? (
            <div className="mt-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              {breakerAlert}
            </div>
          ) : null}

          {showMathSpec ? (
            <div className="mt-3 grid gap-2 rounded-xl border border-slate-800 bg-slate-950/90 p-3 text-[11px] leading-relaxed text-slate-300 sm:grid-cols-3">
              <div>
                <div className="font-semibold text-emerald-300">1. Surface IV + BGK Discrete Shift</div>
                <p className="mt-0.5 text-slate-400">
                  Deriv prices 5t–8t NOTOUCH via continuous reflection 2(1 − Φ(B / σ√N)). Discrete 1-tick monitoring shifts the effective knockout boundary outward to B + 0.5826σ (Broadie-Glasserman-Kou 1997), creating +4–8 pp survival edge during compressed variance.
                </p>
              </div>
              <div>
                <div className="font-semibold text-sky-300">2. JD10–JD100 Merton Post-Shock Skew</div>
                <p className="mt-0.5 text-slate-400">
                  Separates jump-immune Bipower Variation σ_BPV from Poisson jumps (λ = 1/1200 s⁻¹). Over 15s horizons, zero-jump probability is 98.76% (adverse jump hazard 0.62%), while Deriv quotes reflect pooled jump-diffusion volatility.
                </p>
              </div>
              <div>
                <div className="font-semibold text-amber-300">3. $13 Principal Shield &amp; Mid-Flight Exit</div>
                <p className="mt-0.5 text-slate-400">
                  Zero Martingale: $0.35 base stake never rises after losses and snaps to $0.35 whenever Net P&amp;L &le; $0.00 (max cap &le; $0.70). Live proposal_open_contract harvests &ge;60% max profit early with a hard Final-Tick Guard.
                </p>
              </div>
            </div>
          ) : null}
        </article>

        {/* 60fps Stochastic Gap Manifold Visualizer + Live Edge Diagnostics */}
        <article className="rounded-2xl border border-slate-800 bg-slate-900/85 p-3.5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-1">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
              60fps Implied-vs-Realized Gap Manifold · {focusedRow?.symbol}
            </h3>
            <span className="text-[10px] text-slate-400">
              Tap any market row below to inspect its live cone &amp; barrier moat
            </span>
          </div>

          <GapManifoldCanvas state={canvasState} />

          {focusedRow?.plan ? (
            <div className="mt-2.5 grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2">
                <div className="text-[10px] text-slate-400">Implied vs Shrunk σ</div>
                <div className="mt-0.5 font-mono font-semibold text-slate-100">
                  {focusedRow.valuation
                    ? `${focusedRow.valuation.sigmaImplied.toFixed(3)} vs ${focusedRow.valuation.sigmaRealized.toFixed(3)}`
                    : `— vs ${focusedRow.plan.sigmaShrunk.toFixed(3)}`}
                </div>
                <div className="text-[10px] text-emerald-300">
                  {focusedRow.valuation
                    ? `Vol Gap ${focusedRow.valuation.volGapPct >= 0 ? "+" : ""}${focusedRow.valuation.volGapPct.toFixed(1)}%`
                    : "Awaiting quote cycle"}
                </div>
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2">
                <div className="text-[10px] text-slate-400">Posterior p* vs Implied p</div>
                <div className="mt-0.5 font-mono font-semibold text-slate-100">
                  {focusedRow.valuation
                    ? `${(focusedRow.valuation.pPosterior * 100).toFixed(1)}% vs ${(focusedRow.valuation.pImplied * 100).toFixed(1)}%`
                    : "—"}
                </div>
                <div className="text-[10px] text-sky-300">
                  {focusedRow.valuation
                    ? `Δp ${focusedRow.valuation.probGapPp >= 0 ? "+" : ""}${focusedRow.valuation.probGapPp.toFixed(1)} pp (N₀=24)`
                    : "Bayesian shrinkage active"}
                </div>
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2">
                <div className="text-[10px] text-slate-400">Vig-Adjusted Net EV</div>
                <div
                  className={
                    "mt-0.5 font-mono text-sm font-bold " +
                    ((focusedRow.valuation?.evPct ?? 0) >= minEvPct
                      ? "text-emerald-400"
                      : (focusedRow.valuation?.evPct ?? 0) > 0
                        ? "text-amber-300"
                        : "text-slate-300")
                  }
                >
                  {focusedRow.valuation
                    ? `${focusedRow.valuation.evPct >= 0 ? "+" : ""}${focusedRow.valuation.evPct.toFixed(2)}%`
                    : "—"}
                </div>
                <div className="text-[10px] text-slate-400">Gate: &ge; +{minEvPct.toFixed(1)}%</div>
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2">
                <div className="text-[10px] text-slate-400">Active Contract Structure</div>
                <div className="mt-0.5 font-mono font-semibold text-slate-100">
                  {focusedRow.plan.contractType} {focusedRow.plan.barrier ?? ""}{" "}
                  ({focusedRow.plan.duration}
                  {focusedRow.plan.durationUnit})
                </div>
                <div className="truncate text-[10px] text-slate-400">
                  {GAP_ARCHETYPE_LABEL[focusedRow.plan.archetype]}
                </div>
              </div>
            </div>
          ) : null}
        </article>

        {/* Live Session Ledger + Active Open Ticket Telemetry */}
        <article className="rounded-2xl border border-slate-800 bg-slate-900/85 p-3.5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
              Live Session Ledger &amp; Active Mid-Flight Harvester
            </h3>
            <button
              type="button"
              onClick={handleResetLedger}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-[10px] text-slate-300 hover:border-slate-500"
            >
              Reset Session Ledger
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2.5">
              <div className="text-[10px] text-slate-400">Session Net P&amp;L</div>
              <div
                className={
                  "mt-0.5 font-mono text-sm font-bold " +
                  (sessionMetrics.netPnl > 0
                    ? "text-emerald-400"
                    : sessionMetrics.netPnl < 0
                      ? "text-rose-400"
                      : "text-slate-100")
                }
              >
                {sessionMetrics.netPnl >= 0 ? "+" : ""}${sessionMetrics.netPnl.toFixed(2)}
              </div>
              {sessionRatchet && computeSessionRatchetFloor(sessionPeakPnl, ratchetAnchorPnl) !== null ? (
                <div className="mt-0.5 font-mono text-[9.5px] text-emerald-300">
                  Floor Locked: +${computeSessionRatchetFloor(sessionPeakPnl, ratchetAnchorPnl)!.toFixed(2)}
                </div>
              ) : null}
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2.5">
              <div className="text-[10px] text-slate-400">Wins / Losses</div>
              <div className="mt-0.5 font-mono text-sm font-semibold text-slate-100">
                {sessionMetrics.wins}W / {sessionMetrics.losses}L ({sessionMetrics.winRatePct}%)
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2.5">
              <div className="text-[10px] text-slate-400">Profit Factor</div>
              <div
                className={
                  "mt-0.5 font-mono text-sm font-semibold " +
                  ((sessionMetrics.profitFactor ?? 0) >= 1.6 ? "text-emerald-400" : "text-slate-100")
                }
              >
                {sessionMetrics.profitFactor !== null ? `${sessionMetrics.profitFactor.toFixed(2)}×` : "—"}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2.5">
              <div className="text-[10px] text-slate-400">Max Drawdown</div>
              <div className="mt-0.5 font-mono text-sm font-semibold text-rose-300">
                -${sessionMetrics.maxDrawdown.toFixed(2)}
              </div>
            </div>

            <div className="col-span-2 rounded-xl border border-slate-800 bg-slate-950/80 p-2.5 sm:col-span-1">
              <div className="text-[10px] text-slate-400">Active Tickets</div>
              <div className="mt-0.5 font-mono text-sm font-semibold text-sky-300">
                {openTickets.length} Live
              </div>
            </div>
          </div>

          {/* Open Ticket Card */}
          {openTickets.length > 0 ? (
            <div className="mt-2.5 space-y-2">
              {openTickets.map((t) => {
                const liveProfit = t.bidPrice - t.buyPrice;
                const maxNet = Math.max(0.01, t.payout - t.buyPrice);
                const capPct = (liveProfit / maxNet) * 100;
                const finalGuard =
                  !t.isValidToSell ||
                  (t.plan.durationUnit === "t" ? t.remainingTicks <= 1 : t.remainingSeconds <= 2);

                return (
                  <div
                    key={t.contractId}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-2.5 text-xs"
                  >
                    <div>
                      <div className="font-semibold text-slate-100">
                        #{t.contractId} · {t.symbol} {t.plan.contractType} {t.plan.barrier ?? ""} (
                        {t.plan.durationUnit === "t"
                          ? `${t.remainingTicks}t left`
                          : `${Math.ceil(t.remainingSeconds)}s left`}
                        )
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-slate-300">
                        Buy ${t.buyPrice.toFixed(2)} · Bid ${t.bidPrice.toFixed(2)} · Capture {capPct.toFixed(0)}%
                        {computeTicketRatchetFloor(t.peakBidPrice - t.buyPrice) !== null
                          ? ` · Ratchet Floor +$${computeTicketRatchetFloor(t.peakBidPrice - t.buyPrice)!.toFixed(2)}`
                          : ` / ${harvestTargetPct}%`}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <span
                        className={
                          "font-mono text-sm font-bold " +
                          (liveProfit >= 0 ? "text-emerald-300" : "text-rose-300")
                        }
                      >
                        {liveProfit >= 0 ? "+" : ""}${liveProfit.toFixed(2)}
                      </span>
                      <button
                        type="button"
                        disabled={finalGuard || t.sellInFlight}
                        onClick={() => handleManualHarvestTicket(t.contractId)}
                        className="rounded-lg bg-emerald-400 px-2.5 py-1 text-[11px] font-bold text-slate-950 disabled:opacity-40"
                      >
                        {finalGuard ? "Final-Tick Guard" : "Harvest Bid"}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
        </article>

        {/* Risk Governor & Gap Parameter Controls */}
        <article className="rounded-2xl border border-slate-800 bg-slate-900/85 p-3.5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
              Quantitative Controls &amp; Circuit Breakers
            </h3>
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-emerald-200">
                <input
                  type="checkbox"
                  checked={sessionRatchet}
                  onChange={(e) => setSessionRatchet(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-950 text-emerald-400"
                />
                <span>Uncapped Profit Ratchet (Banks +$0.30 on +$0.40 reversal; lets +$1.20+ run)</span>
              </label>

              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
                <input
                  type="checkbox"
                  checked={profitScaling}
                  onChange={(e) => setProfitScaling(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-950 text-emerald-400"
                />
                <span>Profit-Funded ¼-Kelly (&le; $0.70 cap)</span>
              </label>
            </div>
          </div>

          <div className="mb-2.5 flex flex-wrap gap-1.5 text-[11px]">
            {(
              [
                { id: "all", label: "All Tri-Gap (10 Markets)" },
                { id: "surface_iv_gap", label: "1HZ* IV + BGK Surface" },
                { id: "jump_skew_gap", label: "JD* Post-Shock Skew" },
                { id: "expansion_gamma_gap", label: "Expansion ONETOUCH" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterMode(tab.id)}
                className={
                  "rounded-lg px-2.5 py-1 font-medium transition " +
                  (filterMode === tab.id
                    ? "bg-emerald-500/20 text-emerald-200 border border-emerald-500/40"
                    : "border border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200")
                }
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            <label className="rounded-xl border border-slate-800 bg-slate-950 p-2">
              <span className="block text-[10px] text-slate-400">Base Stake ($0.35–$0.70)</span>
              <input
                type="number"
                step="0.05"
                min={GAP_BASE_STAKE}
                max={GAP_MAX_LOSS_CAP}
                value={baseStake}
                onChange={(e) =>
                  setBaseStake(clampGap(Number(e.target.value) || GAP_BASE_STAKE, GAP_BASE_STAKE, GAP_MAX_LOSS_CAP))
                }
                className="mt-1 w-full bg-transparent font-mono text-xs font-semibold text-slate-100 focus:outline-none"
              />
            </label>

            <label className="rounded-xl border border-slate-800 bg-slate-950 p-2">
              <span className="block text-[10px] text-slate-400">Min Net EV Gate (&ge;5%)</span>
              <input
                type="number"
                step="0.5"
                min={GAP_MIN_EV_HARD_FLOOR}
                max="25"
                value={minEvPct}
                onChange={(e) =>
                  setMinEvPct(clampGap(Number(e.target.value) || GAP_MIN_EV_HARD_FLOOR, GAP_MIN_EV_HARD_FLOOR, 25))
                }
                className="mt-1 w-full bg-transparent font-mono text-xs font-semibold text-emerald-300 focus:outline-none"
              />
            </label>

            <label className="rounded-xl border border-slate-800 bg-slate-950 p-2">
              <span className="block text-[10px] text-slate-400">Early Harvest (&ge;60%)</span>
              <input
                type="number"
                step="2"
                min="60"
                max="90"
                value={harvestTargetPct}
                onChange={(e) => setHarvestTargetPct(clampGap(Number(e.target.value) || 62, 60, 90))}
                className="mt-1 w-full bg-transparent font-mono text-xs font-semibold text-sky-300 focus:outline-none"
              />
            </label>

            <label className="rounded-xl border border-slate-800 bg-slate-950 p-2">
              <span className="block text-[10px] text-slate-400">Session SL ($)</span>
              <input
                type="number"
                step="0.35"
                min="0.35"
                max="50"
                value={stopLossUsd}
                onChange={(e) => setStopLossUsd(Math.max(0.35, Number(e.target.value) || 1.4))}
                className="mt-1 w-full bg-transparent font-mono text-xs font-semibold text-rose-300 focus:outline-none"
              />
            </label>

            <label className="col-span-2 rounded-xl border border-slate-800 bg-slate-950 p-2 sm:col-span-1">
              <span className="block text-[10px] text-slate-400">Session TP ($)</span>
              <input
                type="number"
                step="0.35"
                min="0.35"
                max="100"
                value={takeProfitUsd}
                onChange={(e) => setTakeProfitUsd(Math.max(0.35, Number(e.target.value) || 2.45))}
                className="mt-1 w-full bg-transparent font-mono text-xs font-semibold text-emerald-300 focus:outline-none"
              />
            </label>
          </div>
        </article>

        {/* 10-Market Live Tri-Gap Matrix */}
        <article className="rounded-2xl border border-slate-800 bg-slate-900/85 p-3.5">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
                10-Market Volatility &amp; Jump Gap Matrix
              </h3>
              <p className="text-[11px] text-slate-400">
                1HZ* routes resellable 15s–30s (or 5t–10t) barriers; JD10–JD100 routes &ge;15s sellable intraday contracts.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {rows.map((r) => {
              const dec = decimalsForPip(r.pipSize);
              const val = r.valuation;
              const isSelected = r.symbol === (canvasState?.symbol ?? focusedSymbol);

              return (
                <div
                  key={r.symbol}
                  onClick={() => setFocusedSymbol(r.symbol)}
                  className={
                    "cursor-pointer rounded-xl border p-2.5 transition " +
                    (isSelected
                      ? "border-emerald-500/50 bg-slate-950"
                      : "border-slate-800 bg-slate-950/75 hover:border-slate-700")
                  }
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-bold text-slate-100">{r.symbol}</span>
                        <span
                          className={
                            "rounded px-1.5 py-0.5 text-[9px] font-semibold uppercase " +
                            (r.family === "jump"
                              ? "bg-purple-500/20 text-purple-300"
                              : "bg-sky-500/20 text-sky-300")
                          }
                        >
                          {r.family === "jump" ? "Jump ≥15s" : "1s Continuous"}
                        </span>
                        <span
                          className={
                            "rounded px-1.5 py-0.5 text-[9px] font-mono " +
                            (r.ready
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-slate-800 text-slate-400")
                          }
                        >
                          {r.ready ? "WARM" : `${r.samples}/${GAP_WARM_TICKS}t`}
                        </span>
                      </div>

                      <div className="mt-0.5 font-mono text-[11px] text-slate-300">
                        Spot {r.spot !== null ? r.spot.toFixed(dec) : "—"}
                        {r.plan
                          ? ` · ${r.plan.contractType} ${r.plan.barrier ?? ""} (${r.plan.duration}${r.plan.durationUnit})`
                          : ""}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <div className="text-right font-mono">
                        <div
                          className={
                            "text-xs font-bold " +
                            (val?.qualifies
                              ? "text-emerald-400"
                              : (val?.evPct ?? 0) > 0
                                ? "text-amber-300"
                                : "text-slate-400")
                          }
                        >
                          {val ? `${val.evPct >= 0 ? "+" : ""}${val.evPct.toFixed(1)}% EV` : "quoting…"}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          {val ? `Δσ ${val.volGapPct >= 0 ? "+" : ""}${val.volGapPct.toFixed(0)}%` : ""}
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={!r.plan || !connected || openTickets.length > 0}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          void executeGapTicket(r.symbol, "manual");
                        }}
                        className="rounded-lg bg-emerald-500 px-2.5 py-1.5 text-[11px] font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-40"
                      >
                        Fire Gap
                      </button>
                    </div>
                  </div>

                  {r.plan ? (
                    <div className="mt-1.5 truncate border-t border-slate-800/80 pt-1 text-[10px] text-slate-400">
                      {r.statusNote ? `Note: ${r.statusNote}` : r.plan.rationale}
                    </div>
                  ) : r.statusNote ? (
                    <div className="mt-1.5 truncate border-t border-slate-800/80 pt-1 text-[10px] text-amber-300">
                      {r.statusNote}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </article>

        {/* Trade & Signal Audit Log + Export CSV */}
        <article className="rounded-2xl border border-slate-800 bg-slate-900/85 p-3.5">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
              Trade &amp; Signal Audit Log ({auditLogs.length})
            </h3>
            <button
              type="button"
              disabled={auditLogs.length === 0}
              onClick={handleDownloadCsv}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:border-emerald-400 disabled:opacity-40"
            >
              Export CSV
            </button>
          </div>

          {auditLogs.length === 0 ? (
            <p className="text-xs text-slate-400">
              Audit stream armed — signals, fills, early harvests, and settlements record here.
            </p>
          ) : (
            <div className="max-h-60 space-y-1.5 overflow-y-auto pr-1">
              {auditLogs.slice(0, 60).map((row) => (
                <div
                  key={row.id}
                  className="rounded-lg border border-slate-800/80 bg-slate-950/80 px-2.5 py-1.5 text-[11px]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="font-semibold text-slate-200">
                      [{row.event}] {row.symbol} {row.contractType !== "-" ? row.contractType : ""}{" "}
                      {row.barrier !== "-" ? row.barrier : ""}
                    </span>
                    <span className="font-mono text-[10px] text-slate-400">
                      {row.profit !== 0 ? `${row.profit >= 0 ? "+" : ""}$${row.profit.toFixed(2)} · ` : ""}
                      {row.timestampIso.slice(11, 19)}
                    </span>
                  </div>
                  <div className="mt-0.5 text-slate-400">{row.note}</div>
                </div>
              ))}
            </div>
          )}
        </article>
      </div>

      {/* Real Money Confirmation Guard Modal */}
      {realModalOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm real money execution"
        >
          <div className="w-full max-w-md space-y-3 rounded-2xl border border-rose-500/40 bg-slate-900 p-4 text-xs text-slate-200">
            <h3 className="text-sm font-bold text-rose-300">Arm Gap Engine on Real Account ({accountId})?</h3>
            <p className="text-slate-300">
              Principal Protection is active ($0.35 base unit, zero Martingale, worst-case cap &le; $0.70, Session SL -${stopLossUsd.toFixed(2)}). Type <strong>REAL</strong> to confirm.
            </p>
            <input
              type="text"
              value={realConfirmInput}
              onChange={(e) => setRealConfirmInput(e.target.value)}
              placeholder="REAL"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRealModalOpen(false)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={realConfirmInput.trim().toUpperCase() !== "REAL"}
                onClick={() => {
                  setRealConfirmed(true);
                  setRealModalOpen(false);
                  armedRef.current = true;
                  setArmed(true);
                  setPhaseText("AUTO-EXEC: ARMED on REAL account.");
                }}
                className="rounded-lg bg-rose-600 px-3.5 py-1.5 font-semibold text-white disabled:opacity-40"
              >
                Confirm &amp; Arm
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
