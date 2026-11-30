/**
 * Page 11 — The Apex Symphony (#/apex-symphony).
 *
 * Magnum Opus Full-Suite Synthesis:
 * - Streams 12 synthetic indices concurrently across all 3 Deriv physics families
 *   (1HZ10V–1HZ100V 1s GBM, R_25/R_75/R_100 2s GBM, and JD25–JD100 Merton Jump-Diffusion).
 * - Dynamically morphs across 4 Cross-Physics Topologies:
 *     Ω-1: Subordinate Zero-Double-Loss Corridor (15s NOTOUCH Shield + 30s ONETOUCH Wing)
 *     Ω-2: Cross-Physics Hybrid Smash (15s Resellable ONETOUCH + 1t 70% Low-Vig Digit Subsidy)
 *     Ω-3: Merton Post-Shock & Variance-Ratio Skew Harvester (JD25–JD100 >=15s Resellable)
 *     Ω-4: House-Money Quantum Vault Cannon (ACCU 3–4% or 70%-Insured 9.09x DIGITMATCH,
 *          strictly locked until Session Net P&L >= +$0.75 so core principal is never exposed).
 * - Uncapped High-Water-Mark Profit Ratchet + Phase-2 Subordinate MTM Salvage + Final-Tick Guard.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";
import type { Account, ContractOffer, DerivSession, Quote, QuoteRequest, Tick } from "@/deriv";
import { DerivError, isRateLimit } from "@/deriv";
import ApexSymphonyCanvas from "@/components/ApexSymphonyCanvas";
import type { ApexCanvasState } from "@/components/ApexSymphonyCanvas";
import {
  APEX_BASE_STAKE,
  APEX_COOLDOWN_MS,
  APEX_DEFAULT_MIN_EV_PCT,
  APEX_DEFAULT_SL_USD,
  APEX_DEFAULT_TP_USD,
  APEX_HOUSE_CANNON_UNLOCK_USD,
  APEX_INTERLEAVED_SYMBOLS,
  APEX_MAX_SINGLE_STAKE,
  APEX_QUOTE_INTERVAL_MS,
  APEX_QUOTE_TTL_MS,
  APEX_SEED_TICKS,
  APEX_STAGGER_MS,
  APEX_SYMBOLS,
  APEX_TOPOLOGY_META,
  APEX_UNIVERSE,
  APEX_WARM_TICKS,
  apexMarketMeta,
  buildApexAuditCsv,
  buildApexBlueprint,
  clampApex,
  computeApexPhaseState,
  computeApexSessionRatchetFloor,
  computeApexSessionSummary,
  computeApexTicketRatchetFloor,
  decimalsForPip,
  evaluateApexBlueprintQuotes,
  evaluateApexLegExit,
  extractApexCapabilities,
  round2,
  sanitizeApexBarrier,
} from "@/utils/apexSymphonyMath";
import type {
  ApexAuditEntry,
  ApexFamily,
  ApexJointValuation,
  ApexLegSpec,
  ApexPhaseState,
  ApexSymbolCapabilities,
  ApexTopologyFilter,
  ApexTopologyId,
  ApexTradeBlueprint,
} from "@/utils/apexSymphonyMath";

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

interface CachedApexQuote {
  blueprint: ApexTradeBlueprint;
  valuation: ApexJointValuation;
  fetchedAt: number;
}

interface LiveApexLeg {
  spec: ApexLegSpec;
  contractId: number;
  watchId: string;
  buyPrice: number;
  payout: number;
  bidPrice: number;
  peakBidPrice: number;
  isValidToSell: boolean;
  isSold: boolean;
  sellInFlight: boolean;
  settledProfit: number;
  settledReturn: number;
  exitNote: string | null;
  remainingTicks: number;
  remainingSeconds: number;
  ticksObserved: number;
}

interface ActiveApexRound {
  roundId: number;
  symbol: string;
  blueprint: ApexTradeBlueprint;
  valuation: ApexJointValuation;
  entrySpot: number;
  currentSpot: number;
  openedAt: number;
  legs: LiveApexLeg[];
}

interface ApexScannerRow {
  symbol: string;
  label: string;
  family: ApexFamily;
  samples: number;
  ready: boolean;
  spot: number | null;
  pipSize: number;
  phase: ApexPhaseState | null;
  blueprint: ApexTradeBlueprint | null;
  valuation: ApexJointValuation | null;
  errorNote: string | null;
}

interface ParsedPocFrame {
  contractId: number;
  buyPrice: number;
  payout: number;
  bidPrice: number;
  sellPrice: number | null;
  profit: number | null;
  entrySpot: number | null;
  currentSpot: number | null;
  tickCount: number | null;
  tickStreamLen: number | null;
  dateExpiry: number | null;
  currentSpotTime: number | null;
  isValidToSell: boolean;
  isSold: boolean;
}

function parsePocFrame(raw: unknown): ParsedPocFrame | null {
  if (typeof raw !== "object" || raw === null) return null;
  const root = raw as Record<string, unknown>;
  const poc =
    typeof root.proposal_open_contract === "object" && root.proposal_open_contract !== null
      ? (root.proposal_open_contract as Record<string, unknown>)
      : root;

  const num = (v: unknown, fb = NaN): number => {
    if (typeof v === "number") return Number.isFinite(v) ? v : fb;
    if (typeof v === "string" && v.trim() !== "") {
      const p = Number(v);
      return Number.isFinite(p) ? p : fb;
    }
    return fb;
  };

  const contractId = Math.trunc(num(poc.contract_id, 0));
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

  const buyPrice = num(poc.buy_price, 0);
  const payout = num(poc.payout, 0);
  const bidPrice = num(poc.bid_price, buyPrice);
  const sellRaw = num(poc.sell_price, NaN);
  const profitRaw = num(poc.profit, NaN);
  const entrySpot = num(poc.entry_spot ?? poc.entry_tick, NaN);
  const currentSpot = num(poc.current_spot, NaN);
  const tickCount = num(poc.tick_count, NaN);
  const tickStreamLen = Array.isArray(poc.tick_stream) ? poc.tick_stream.length : NaN;
  const dateExpiry = num(poc.date_expiry, NaN);
  const currentSpotTime = num(poc.current_spot_time, NaN);

  return {
    contractId,
    buyPrice,
    payout,
    bidPrice,
    sellPrice: Number.isFinite(sellRaw) && sellRaw >= 0 ? sellRaw : null,
    profit: Number.isFinite(profitRaw) ? profitRaw : null,
    entrySpot: Number.isFinite(entrySpot) && entrySpot > 0 ? entrySpot : null,
    currentSpot: Number.isFinite(currentSpot) && currentSpot > 0 ? currentSpot : null,
    tickCount: Number.isFinite(tickCount) && tickCount > 0 ? Math.trunc(tickCount) : null,
    tickStreamLen: Number.isFinite(tickStreamLen) ? tickStreamLen : null,
    dateExpiry: Number.isFinite(dateExpiry) && dateExpiry > 0 ? dateExpiry : null,
    currentSpotTime: Number.isFinite(currentSpotTime) && currentSpotTime > 0 ? currentSpotTime : null,
    isValidToSell,
    isSold,
  };
}

function parseMinBarrierHint(msg: string): number | null {
  const m = /(?:at least|minimum(?:\s+barrier)?(?:\s+is)?|more than)\s*[+-]?(\d+(?:\.\d+)?)/i.exec(msg);
  if (!m) return null;
  const val = Number.parseFloat(m[1]);
  return Number.isFinite(val) && val > 0 ? val : null;
}

function isBenignSellError(msg: string): boolean {
  return /already sold|expired|not found among your open|resale.*not offered|invalid.*sell/i.test(msg);
}

function mergeTicks(existing: readonly Tick[], incoming: readonly Tick[]): Tick[] {
  const byEpoch = new Map<number, Tick>();
  const loose: Tick[] = [];
  for (const t of [...existing, ...incoming]) {
    if (!Number.isFinite(t.quote) || t.quote <= 0) continue;
    if (Number.isFinite(t.epoch) && t.epoch > 0) byEpoch.set(t.epoch, t);
    else loose.push(t);
  }
  return [...byEpoch.values()]
    .sort((a, b) => a.epoch - b.epoch)
    .concat(loose)
    .slice(-140);
}

function makeInitialRows(): ApexScannerRow[] {
  return APEX_UNIVERSE.map((m) => ({
    symbol: m.symbol,
    label: m.label,
    family: m.family,
    samples: 0,
    ready: false,
    spot: null,
    pipSize: m.defaultPip,
    phase: null,
    blueprint: null,
    valuation: null,
    errorNote: null,
  }));
}

export default function ApexSymphonyPage({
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
  // 1. ALL useRef declarations strictly hoisted at the top of the component
  const aliveRef = useRef<boolean>(true);
  const connectedRef = useRef<boolean>(connected);
  const accountKindRef = useRef<string>(accountKind);
  const currencyRef = useRef<string>(currency || "USD");

  const armedRef = useRef<boolean>(false);
  const realOkRef = useRef<boolean>(false);
  const execBusyRef = useRef<boolean>(false);
  const cooldownUntilRef = useRef<number>(0);

  const baseStakeRef = useRef<number>(APEX_BASE_STAKE);
  const topologyFilterRef = useRef<ApexTopologyFilter>("auto");
  const houseCannonEnabledRef = useRef<boolean>(true);
  const sessionRatchetEnabledRef = useRef<boolean>(true);
  const oneToOneLockRef = useRef<boolean>(false);
  const minEvPctRef = useRef<number>(APEX_DEFAULT_MIN_EV_PCT);
  const stopLossUsdRef = useRef<number>(APEX_DEFAULT_SL_USD);
  const takeProfitUsdRef = useRef<number>(APEX_DEFAULT_TP_USD);

  const historiesRef = useRef<Map<string, Tick[]>>(new Map());
  const phasesRef = useRef<Map<string, ApexPhaseState>>(new Map());
  const capsRef = useRef<Map<string, ApexSymbolCapabilities>>(new Map());
  const capsLoadingRef = useRef<Set<string>>(new Set());
  const blueprintsRef = useRef<Map<string, ApexTradeBlueprint>>(new Map());
  const quotesRef = useRef<Map<string, CachedApexQuote>>(new Map());
  const minBarrierFloorRef = useRef<Map<string, number>>(new Map());
  const barrierScaleRef = useRef<Map<string, number>>(new Map());
  const horizonTierRef = useRef<Map<string, number>>(new Map());
  const errorsRef = useRef<Map<string, string>>(new Map());
  const subIdsRef = useRef<Map<string, string>>(new Map());
  const streamGenRef = useRef<number>(0);
  const staggerTimersRef = useRef<number[]>([]);
  const quoteBusyRef = useRef<boolean>(false);
  const quoteCursorRef = useRef<number>(0);

  const activeRoundRef = useRef<ActiveApexRound | null>(null);
  const finalizedRoundIdsRef = useRef<Set<number>>(new Set());
  const roundProfitsRef = useRef<number[]>([]);
  const sessionPeakPnlRef = useRef<number>(0);
  const ratchetAnchorPnlRef = useRef<number>(0);
  const roundCounterRef = useRef<number>(0);
  const auditCounterRef = useRef<number>(0);

  // 2. React State
  const [armed, setArmed] = useState<boolean>(false);
  const [realOk, setRealOk] = useState<boolean>(false);
  const [realModalOpen, setRealModalOpen] = useState<boolean>(false);
  const [realConfirmText, setRealConfirmText] = useState<string>("");

  const [baseStake, setBaseStake] = useState<number>(APEX_BASE_STAKE);
  const [topologyFilter, setTopologyFilter] = useState<ApexTopologyFilter>("auto");
  const [houseCannonEnabled, setHouseCannonEnabled] = useState<boolean>(true);
  const [sessionRatchetEnabled, setSessionRatchetEnabled] = useState<boolean>(true);
  const [oneToOneLock, setOneToOneLock] = useState<boolean>(false);
  const [minEvPct, setMinEvPct] = useState<number>(APEX_DEFAULT_MIN_EV_PCT);
  const [stopLossUsd, setStopLossUsd] = useState<number>(APEX_DEFAULT_SL_USD);
  const [takeProfitUsd, setTakeProfitUsd] = useState<number>(APEX_DEFAULT_TP_USD);

  const [rows, setRows] = useState<ApexScannerRow[]>(() => makeInitialRows());
  const [focusedSymbol, setFocusedSymbol] = useState<string>("1HZ100V");
  const [activeRound, setActiveRound] = useState<ActiveApexRound | null>(null);
  const [roundProfits, setRoundProfits] = useState<number[]>([]);
  const [sessionPeakPnl, setSessionPeakPnl] = useState<number>(0);
  const [ratchetAnchorPnl, setRatchetAnchorPnl] = useState<number>(0);
  const [auditLogs, setAuditLogs] = useState<ApexAuditEntry[]>([]);
  const [phaseBanner, setPhaseBanner] = useState<string>(
    "Paused — seeding 12-market Cross-Physics Synthesis Manifold (1s GBM + 2s GBM + Merton Jump).",
  );
  const [breakerNotice, setBreakerNotice] = useState<string | null>(null);
  const [showTheorems, setShowTheorems] = useState<boolean>(false);

  // Mirror state into refs synchronously
  connectedRef.current = connected;
  accountKindRef.current = accountKind;
  currencyRef.current = currency || "USD";
  armedRef.current = armed;
  realOkRef.current = realOk;
  baseStakeRef.current = clampApex(baseStake, APEX_BASE_STAKE, APEX_MAX_SINGLE_STAKE);
  topologyFilterRef.current = topologyFilter;
  houseCannonEnabledRef.current = houseCannonEnabled;
  sessionRatchetEnabledRef.current = sessionRatchetEnabled;
  oneToOneLockRef.current = oneToOneLock;
  minEvPctRef.current = clampApex(minEvPct, -5, 25);
  stopLossUsdRef.current = Math.max(0.35, stopLossUsd);
  takeProfitUsdRef.current = Math.max(0.35, takeProfitUsd);

  const sessionSummary = useMemo(() => computeApexSessionSummary(roundProfits), [roundProfits]);

  const appendAudit = useCallback((entry: Omit<ApexAuditEntry, "id" | "timestampIso">) => {
    auditCounterRef.current += 1;
    const item: ApexAuditEntry = {
      ...entry,
      id: auditCounterRef.current,
      timestampIso: new Date().toISOString(),
    };
    setAuditLogs((prev) => [item, ...prev].slice(0, 250));
  }, []);

  const publishRows = useCallback(() => {
    const now = Date.now();
    const filterNow = topologyFilterRef.current;
    const next: ApexScannerRow[] = APEX_UNIVERSE.map((m) => {
      const phase = phasesRef.current.get(m.symbol) ?? null;
      const caps = capsRef.current.get(m.symbol);
      const bp = blueprintsRef.current.get(m.symbol) ?? null;
      const cached = quotesRef.current.get(m.symbol) ?? null;
      const fresh =
        cached !== null &&
        bp !== null &&
        now - cached.fetchedAt <= APEX_QUOTE_TTL_MS &&
        (filterNow === "auto" || cached.blueprint.topology === filterNow);
      return {
        symbol: m.symbol,
        label: m.label,
        family: m.family,
        samples: phase?.samples ?? 0,
        ready: phase?.ready ?? false,
        spot: phase && phase.spot > 0 ? phase.spot : null,
        pipSize: caps?.pipSize ?? m.defaultPip,
        phase,
        blueprint: fresh ? cached.blueprint : bp,
        valuation: fresh ? cached.valuation : null,
        errorNote: errorsRef.current.get(m.symbol) ?? null,
      };
    });
    setRows(next);
  }, []);

  const recomputeBlueprint = useCallback((symbol: string) => {
    const hist = historiesRef.current.get(symbol) ?? [];
    const caps = capsRef.current.get(symbol);
    const phase = computeApexPhaseState(hist, symbol, caps?.pipSize);
    phasesRef.current.set(symbol, phase);
    if (!phase.ready || !caps) {
      blueprintsRef.current.delete(symbol);
      return;
    }

    const netPnlNow = roundProfitsRef.current.reduce((a, b) => a + b, 0);
    const bp = buildApexBlueprint({
      phase,
      caps,
      sessionNetPnl: netPnlNow,
      baseStake: baseStakeRef.current,
      topologyFilter: topologyFilterRef.current,
      houseCannonEnabled: houseCannonEnabledRef.current,
      oneToOneLockEnabled: oneToOneLockRef.current,
      minBarrierFloor: minBarrierFloorRef.current.get(symbol),
      barrierScale: barrierScaleRef.current.get(symbol) ?? 1.0,
      horizonTier: horizonTierRef.current.get(symbol) ?? 0,
    });

    if (bp) {
      blueprintsRef.current.set(symbol, bp);
    } else {
      blueprintsRef.current.delete(symbol);
    }
  }, []);

  useEffect(() => {
    for (const sym of APEX_SYMBOLS) {
      recomputeBlueprint(sym);
      const nextBp = blueprintsRef.current.get(sym);
      const cached = quotesRef.current.get(sym);
      if (!nextBp || (cached && topologyFilter !== "auto" && cached.blueprint.topology !== topologyFilter)) {
        quotesRef.current.delete(sym);
      }
    }
    publishRows();
  }, [baseStake, houseCannonEnabled, minEvPct, oneToOneLock, publishRows, recomputeBlueprint, topologyFilter]);

  // Self-healing multi-leg & ACCU quote engine
  const priceBlueprintWithHygiene = useCallback(
    async (baseBp: ApexTradeBlueprint): Promise<CachedApexQuote | null> => {
      const session = sessionRef.current;
      if (!session || !connectedRef.current) return null;

      const quoteOnce = async (candidate: ApexTradeBlueprint): Promise<CachedApexQuote | null> => {
        let quotes: Quote[];
        if (candidate.legs.length === 1 && candidate.legs[0].contractType === "ACCU") {
          const leg = candidate.legs[0];
          const q = await session.quoteAccumulator({
            symbol: candidate.symbol,
            stake: leg.stake,
            currency: currencyRef.current,
            growthRate: leg.growthRate ?? 0.03,
            takeProfit: leg.takeProfitUsd ?? round2(leg.stake * 0.36),
          });
          quotes = [q];
        } else {
          const reqs: QuoteRequest[] = candidate.legs.map((leg) => ({
            symbol: candidate.symbol,
            contract: leg.contractType,
            barrier: leg.barrier,
            duration: leg.duration,
            durationUnit: leg.durationUnit,
            stake: leg.stake,
            currency: currencyRef.current,
          }));
          quotes = reqs.length === 1 ? [await session.quote(reqs[0])] : await session.quoteBundle(reqs);
        }

        const valuation = evaluateApexBlueprintQuotes({
          blueprint: candidate,
          quotes,
          minEvPct: minEvPctRef.current,
        });
        if (!valuation) return null;
        return {
          blueprint: candidate,
          valuation,
          fetchedAt: Date.now(),
        };
      };

      const escalateSubordinateTier = async (initial: CachedApexQuote): Promise<CachedApexQuote> => {
        if (initial.blueprint.topology !== "subordinate_scissors") {
          return initial;
        }
        const sym = initial.blueprint.symbol;
        const phase = phasesRef.current.get(sym);
        const caps = capsRef.current.get(sym);
        if (!phase || !caps) return initial;

        let best = initial;
        // 1. Self-calibrate barrierScale directly against Deriv's live implied volatility surface:
        //    - If Wing Payout < Total Ask - 0.02 (inner barrier too close), widen by 1.15x so 0% double-loss holds!
        //    - If Shield Payout <= Shield Ask + 0.03 (outer barrier too wide), tighten by 0.88x so EV rises!
        const qShield = best.valuation.quotes[0];
        const qWing = best.valuation.quotes[1];
        const curScale = barrierScaleRef.current.get(sym) ?? 1.0;
        let nextScale: number | null = null;
        if (!best.valuation.zeroDoubleLossGuaranteed && qWing && qWing.payout < best.valuation.totalAsk - 0.02) {
          nextScale = clampApex(curScale * 1.16, 0.65, 2.2);
        } else if (
          best.valuation.zeroDoubleLossGuaranteed &&
          !best.valuation.qualifies &&
          qShield &&
          qWing &&
          qShield.payout <= qShield.ask + 0.04 &&
          qWing.payout >= best.valuation.totalAsk + 0.16
        ) {
          nextScale = clampApex(curScale * 0.88, 0.65, 2.2);
        }

        if (nextScale !== null && Math.abs(nextScale - curScale) >= 0.02) {
          const scaledBp = buildApexBlueprint({
            phase,
            caps,
            sessionNetPnl: roundProfitsRef.current.reduce((a, b) => a + b, 0),
            baseStake: baseStakeRef.current,
            topologyFilter: "subordinate_scissors",
            oneToOneLockEnabled: oneToOneLockRef.current,
            minBarrierFloor: minBarrierFloorRef.current.get(sym),
            barrierScale: nextScale,
            horizonTier: horizonTierRef.current.get(sym) ?? 0,
          });
          if (scaledBp) {
            try {
              const scaledQuoted = await quoteOnce(scaledBp);
              if (scaledQuoted) {
                barrierScaleRef.current.set(sym, nextScale);
                blueprintsRef.current.set(sym, scaledBp);
                best = scaledQuoted;
              }
            } catch {
              // Keep initial quote
            }
          }
        }

        if (best.valuation.zeroDoubleLossGuaranteed && best.valuation.qualifies) {
          return best;
        }

        const curTier = horizonTierRef.current.get(sym) ?? 0;
        for (let t = curTier + 1; t <= 2; t += 1) {
          const nextBp = buildApexBlueprint({
            phase,
            caps,
            sessionNetPnl: roundProfitsRef.current.reduce((a, b) => a + b, 0),
            baseStake: baseStakeRef.current,
            topologyFilter: "subordinate_scissors",
            oneToOneLockEnabled: oneToOneLockRef.current,
            minBarrierFloor: minBarrierFloorRef.current.get(sym),
            barrierScale: barrierScaleRef.current.get(sym) ?? 1.0,
            horizonTier: t,
          });
          if (!nextBp || nextBp.longHorizonSec === best.blueprint.longHorizonSec) continue;
          try {
            const nextQuoted = await quoteOnce(nextBp);
            if (nextQuoted) {
              horizonTierRef.current.set(sym, t);
              blueprintsRef.current.set(sym, nextBp);
              best = nextQuoted;
              if (nextQuoted.valuation.zeroDoubleLossGuaranteed && nextQuoted.valuation.qualifies) break;
            }
          } catch {
            break;
          }
        }
        return best;
      };

      let result: CachedApexQuote | null = null;
      try {
        const first = await quoteOnce(baseBp);
        if (first) result = await escalateSubordinateTier(first);
        errorsRef.current.delete(baseBp.symbol);
      } catch (err) {
        if (isRateLimit(err)) return null;
        const msg = err instanceof Error ? err.message : String(err);
        const hint = parseMinBarrierHint(msg);
        if (baseBp.innerOffset > 0 && /barrier/i.test(msg)) {
          const raisedInner =
            hint !== null
              ? Math.max(hint + baseBp.pipSize * 2, baseBp.innerOffset * 1.1)
              : baseBp.innerOffset * 1.28;
          minBarrierFloorRef.current.set(baseBp.symbol, raisedInner);
          const cleanIn = sanitizeApexBarrier(raisedInner, baseBp.pipSize, baseBp.polarity, 20, raisedInner);
          const rawOut = Math.max(cleanIn.offset + baseBp.pipSize * 2, cleanIn.offset / 0.84);
          const cleanOut = sanitizeApexBarrier(rawOut, baseBp.pipSize, baseBp.polarity, 22, rawOut);

          const adjustedLegs = baseBp.legs.map((leg) => {
            if (leg.role === "wing_onetouch") {
              return { ...leg, barrier: cleanIn.barrier, barrierOffset: cleanIn.offset };
            }
            if (leg.role === "shield_notouch") {
              return { ...leg, barrier: cleanOut.barrier, barrierOffset: cleanOut.offset };
            }
            return leg;
          });
          const adjustedBp: ApexTradeBlueprint = {
            ...baseBp,
            innerOffset: cleanIn.offset,
            outerOffset: cleanOut.offset,
            legs: adjustedLegs,
          };
          try {
            const retried = await quoteOnce(adjustedBp);
            if (retried) result = await escalateSubordinateTier(retried);
            errorsRef.current.delete(baseBp.symbol);
          } catch (retryErr) {
            const rMsg = retryErr instanceof Error ? retryErr.message : String(retryErr);
            errorsRef.current.set(baseBp.symbol, rMsg.slice(0, 68));
            return null;
          }
        } else {
          errorsRef.current.set(baseBp.symbol, msg.slice(0, 68));
          return null;
        }
      }

      // In "auto" synthesis mode on continuous markets, also compare Ω-2 Hybrid Cross-Smash if Ω-1 didn't qualify
      if (
        result &&
        !result.valuation.qualifies &&
        topologyFilterRef.current === "auto" &&
        baseBp.topology === "subordinate_scissors"
      ) {
        const phase = phasesRef.current.get(baseBp.symbol);
        const caps = capsRef.current.get(baseBp.symbol);
        if (phase && caps && caps.digitOverUnderAvailable && phase.fastExpansionRatio >= 1.01) {
          const hybridBp = buildApexBlueprint({
            phase,
            caps,
            sessionNetPnl: roundProfitsRef.current.reduce((a, b) => a + b, 0),
            baseStake: baseStakeRef.current,
            topologyFilter: "hybrid_cross_smash",
            minBarrierFloor: minBarrierFloorRef.current.get(baseBp.symbol),
          });
          if (hybridBp) {
            try {
              const hybridQuoted = await quoteOnce(hybridBp);
              if (hybridQuoted && hybridQuoted.valuation.evPct > result.valuation.evPct) {
                blueprintsRef.current.set(baseBp.symbol, hybridBp);
                result = hybridQuoted;
              }
            } catch {
              // Keep primary Ω-1 quote
            }
          }
        }
      }

      return result;
    },
    [sessionRef],
  );

  // Execute Multi-Leg or Single-Leg Apex Blueprint
  const executeApexRound = useCallback(
    async (symbol: string, origin: "auto" | "manual") => {
      const session = sessionRef.current;
      if (!session || !connectedRef.current) {
        if (origin === "manual") onConnect();
        return;
      }
      if (accountKindRef.current === "real" && !realOkRef.current) {
        setRealConfirmText("");
        setRealModalOpen(true);
        return;
      }
      if (execBusyRef.current || activeRoundRef.current !== null) return;
      if (origin === "auto" && Date.now() < cooldownUntilRef.current) return;

      const bp = blueprintsRef.current.get(symbol);
      if (!bp) return;

      execBusyRef.current = true;
      try {
        const cached = quotesRef.current.get(symbol);
        const fresh =
          cached && Date.now() - cached.fetchedAt <= 5500 && cached.blueprint.topology === bp.topology
            ? cached
            : await priceBlueprintWithHygiene(bp);

        if (!fresh) return;
        quotesRef.current.set(symbol, fresh);

        if (origin === "auto" && !fresh.valuation.qualifies) {
          publishRows();
          return;
        }

        appendAudit({
          event: "BLUEPRINT",
          symbol,
          topologyCode: fresh.blueprint.topologyCode,
          totalStake: fresh.valuation.totalAsk,
          totalReturn: 0,
          netPnl: 0,
          evPct: fresh.valuation.evPct,
          summary: `${origin.toUpperCase()} [${fresh.blueprint.topologyName}] — ${fresh.blueprint.rationale}`,
        });

        setPhaseBanner(
          `Executing ${fresh.blueprint.topologyCode} on ${symbol} (${fresh.blueprint.legs.length} leg(s), EV +${fresh.valuation.evPct.toFixed(1)}%)…`,
        );

        let activeQuotePack = fresh;
        let buyOutcomes = await Promise.allSettled(
          activeQuotePack.valuation.quotes.map((q) => session.buy(q.id, q.ask)),
        );
        // If cached proposal expired mid-flight, re-quote once immediately and retry buy
        if (buyOutcomes.every((o) => o.status === "rejected")) {
          const requoted = await priceBlueprintWithHygiene(bp);
          if (requoted && (origin === "manual" || requoted.valuation.qualifies)) {
            activeQuotePack = requoted;
            quotesRef.current.set(symbol, requoted);
            buyOutcomes = await Promise.allSettled(
              requoted.valuation.quotes.map((q) => session.buy(q.id, q.ask)),
            );
          }
        }

        const liveLegs: LiveApexLeg[] = [];
        for (let i = 0; i < buyOutcomes.length; i += 1) {
          const outcome = buyOutcomes[i];
          if (outcome.status === "fulfilled" && outcome.value > 0) {
            const cid = outcome.value;
            const q = activeQuotePack.valuation.quotes[i];
            const spec = activeQuotePack.blueprint.legs[i];
            let watchId = "";
            try {
              watchId = await session.watch(cid);
            } catch {
              watchId = "";
            }
            const initSec =
              spec.durationUnit === "m"
                ? spec.duration * 60
                : spec.durationUnit === "s"
                  ? spec.duration
                  : spec.duration * apexMarketMeta(symbol).tickSeconds;
            liveLegs.push({
              spec,
              contractId: cid,
              watchId,
              buyPrice: q.ask,
              payout: q.payout,
              bidPrice: q.ask,
              peakBidPrice: q.ask,
              isValidToSell: false,
              isSold: false,
              sellInFlight: false,
              settledProfit: 0,
              settledReturn: 0,
              exitNote: null,
              remainingTicks: spec.durationUnit === "t" ? spec.duration : 99,
              remainingSeconds: initSec,
              ticksObserved: 0,
            });
          }
        }

        if (liveLegs.length === 0) {
          const firstRej = buyOutcomes.find((o) => o.status === "rejected") as PromiseRejectedResult | undefined;
          const errMsg = firstRej?.reason instanceof Error ? firstRej.reason.message : "Purchase rejected by Deriv.";
          errorsRef.current.set(symbol, errMsg.slice(0, 68));
          if (origin === "manual") onNotice(errMsg, "bad");
          return;
        }

        roundCounterRef.current += 1;
        const round: ActiveApexRound = {
          roundId: roundCounterRef.current,
          symbol,
          blueprint: activeQuotePack.blueprint,
          valuation: activeQuotePack.valuation,
          entrySpot: activeQuotePack.blueprint.spot,
          currentSpot: activeQuotePack.blueprint.spot,
          openedAt: Date.now(),
          legs: liveLegs,
        };

        activeRoundRef.current = round;
        setActiveRound(round);
        setFocusedSymbol(symbol);

        appendAudit({
          event: "OPEN",
          symbol,
          topologyCode: fresh.blueprint.topologyCode,
          totalStake: round2(liveLegs.reduce((s, l) => s + l.buyPrice, 0)),
          totalReturn: 0,
          netPnl: 0,
          evPct: fresh.valuation.evPct,
          summary: `Opened ${liveLegs.length} leg(s): ${liveLegs.map((l) => `#${l.contractId} ${l.spec.contractType}`).join(" + ")}`,
        });

        setPhaseBanner(
          `Active ${fresh.blueprint.topologyCode} Round #${round.roundId} on ${symbol} — Optimal-Stopping & Ratchet armed.`,
        );
      } finally {
        execBusyRef.current = false;
        publishRows();
      }
    },
    [appendAudit, onConnect, onNotice, priceBlueprintWithHygiene, publishRows, sessionRef],
  );

  // Proposal_open_contract handler across single & multi-leg rounds
  const handleContractFrame = useCallback(
    (rawPayload: unknown) => {
      const frame = parsePocFrame(rawPayload);
      if (!frame) return;
      const round = activeRoundRef.current;
      if (!round) return;

      const legIndex = round.legs.findIndex((l) => l.contractId === frame.contractId);
      if (legIndex < 0) return;

      const session = sessionRef.current;
      const targetLeg = round.legs[legIndex];
      const buyPrice = frame.buyPrice > 0 ? frame.buyPrice : targetLeg.buyPrice;
      const payout = frame.payout > 0 ? frame.payout : targetLeg.payout;
      const bidPrice = frame.bidPrice >= 0 ? frame.bidPrice : targetLeg.bidPrice;
      const peakBidPrice = Math.max(targetLeg.peakBidPrice, bidPrice);
      const entrySpot = frame.entrySpot ?? round.entrySpot;
      const currentSpot =
        frame.currentSpot ?? phasesRef.current.get(round.symbol)?.spot ?? round.currentSpot;

      let remainingTicks = targetLeg.remainingTicks;
      if (targetLeg.spec.durationUnit === "t") {
        const total = frame.tickCount ?? targetLeg.spec.duration;
        const seen = frame.tickStreamLen !== null ? frame.tickStreamLen : targetLeg.ticksObserved;
        remainingTicks = Math.max(0, total - seen);
      }

      let remainingSeconds = targetLeg.remainingSeconds;
      if (frame.dateExpiry !== null) {
        const nowSec = frame.currentSpotTime ?? Math.floor(Date.now() / 1000);
        remainingSeconds = Math.max(0, frame.dateExpiry - nowSec);
      } else if (targetLeg.spec.durationUnit === "s" || targetLeg.spec.durationUnit === "m") {
        const totalSec =
          targetLeg.spec.durationUnit === "m" ? targetLeg.spec.duration * 60 : targetLeg.spec.duration;
        const elapsed = (Date.now() - round.openedAt) / 1000;
        remainingSeconds = Math.max(0, totalSec - elapsed);
      }

      let settledReturn = targetLeg.settledReturn;
      let settledProfit = targetLeg.settledProfit;
      if (frame.isSold) {
        settledReturn = frame.sellPrice !== null ? frame.sellPrice : bidPrice;
        settledProfit =
          frame.profit !== null ? round2(frame.profit) : round2(settledReturn - buyPrice);
        if (targetLeg.watchId && session) {
          void session.forget(targetLeg.watchId).catch(() => undefined);
        }
      }

      const updatedLeg: LiveApexLeg = {
        ...targetLeg,
        buyPrice,
        payout,
        bidPrice,
        peakBidPrice,
        isValidToSell: frame.isValidToSell,
        isSold: frame.isSold,
        settledReturn,
        settledProfit,
        remainingTicks,
        remainingSeconds,
      };

      const nextLegs = round.legs.map((l, idx) => (idx === legIndex ? updatedLeg : l));
      const nextRound: ActiveApexRound = {
        ...round,
        entrySpot,
        currentSpot,
        legs: nextLegs,
      };

      // Check if ALL legs in the sequence have settled
      if (nextLegs.every((l) => l.isSold)) {
        if (finalizedRoundIdsRef.current.has(round.roundId)) return;
        finalizedRoundIdsRef.current.add(round.roundId);
        activeRoundRef.current = null;
        setActiveRound(null);

        const totalCost = round2(nextLegs.reduce((s, l) => s + l.buyPrice, 0));
        const totalCash = round2(nextLegs.reduce((s, l) => s + l.settledReturn, 0));
        const roundNet = round2(nextLegs.reduce((s, l) => s + l.settledProfit, 0));

        roundProfitsRef.current = [...roundProfitsRef.current, roundNet];
        setRoundProfits(roundProfitsRef.current.slice());

        const summaryAfter = computeApexSessionSummary(roundProfitsRef.current);
        if (summaryAfter.netPnl > sessionPeakPnlRef.current) {
          sessionPeakPnlRef.current = summaryAfter.netPnl;
          setSessionPeakPnl(summaryAfter.netPnl);
        }
        cooldownUntilRef.current = Date.now() + APEX_COOLDOWN_MS;

        appendAudit({
          event: "ROUND_SETTLED",
          symbol: round.symbol,
          topologyCode: round.blueprint.topologyCode,
          totalStake: totalCost,
          totalReturn: totalCash,
          netPnl: roundNet,
          evPct: round.valuation.evPct,
          summary: `${round.blueprint.topologyCode} settled ${roundNet >= 0 ? "+" : ""}$${roundNet.toFixed(2)} (${nextLegs
            .map((l) => `${l.spec.contractType} ${l.settledProfit >= 0 ? "+" : ""}$${l.settledProfit.toFixed(2)}`)
            .join(" | ")})`,
        });

        // Recompute all blueprints (immediately unlocks or locks Ω-4 House Vault based on updated P&L!)
        for (const sym of APEX_SYMBOLS) {
          recomputeBlueprint(sym);
        }
        publishRows();

        // Check Session High-Water-Mark Profit Ratchet
        const sessFloor = sessionRatchetEnabledRef.current
          ? computeApexSessionRatchetFloor(sessionPeakPnlRef.current, ratchetAnchorPnlRef.current)
          : null;
        if (armedRef.current && sessFloor !== null && summaryAfter.netPnl <= sessFloor) {
          const msg = `Session Profit Ratchet banked +$${summaryAfter.netPnl.toFixed(2)} from +$${sessionPeakPnlRef.current.toFixed(2)} peak (floor +$${sessFloor.toFixed(2)}).`;
          armedRef.current = false;
          setArmed(false);
          setBreakerNotice(msg);
          setPhaseBanner("Paused — Session Profit Ratchet locked green run.");
          appendAudit({
            event: "BREAKER",
            symbol: "ALL",
            topologyCode: "RATCHET",
            totalStake: 0,
            totalReturn: 0,
            netPnl: summaryAfter.netPnl,
            evPct: 0,
            summary: msg,
          });
          return;
        }

        // Check Session SL / TP Circuit Breakers
        if (summaryAfter.netPnl <= -Math.abs(stopLossUsdRef.current)) {
          const msg = `Session Stop-Loss tripped (${summaryAfter.netPnl.toFixed(2)} ${currencyRef.current} <= -${stopLossUsdRef.current.toFixed(2)}). Auto-exec disarmed.`;
          armedRef.current = false;
          setArmed(false);
          setBreakerNotice(msg);
          setPhaseBanner("Paused — Session Stop-Loss circuit breaker tripped.");
          appendAudit({
            event: "BREAKER",
            symbol: "ALL",
            topologyCode: "SL",
            totalStake: 0,
            totalReturn: 0,
            netPnl: summaryAfter.netPnl,
            evPct: 0,
            summary: msg,
          });
          return;
        }

        if (summaryAfter.netPnl >= Math.abs(takeProfitUsdRef.current)) {
          const msg = `Session Take-Profit achieved (+${summaryAfter.netPnl.toFixed(2)} ${currencyRef.current} >= +${takeProfitUsdRef.current.toFixed(2)}). Auto-exec disarmed.`;
          armedRef.current = false;
          setArmed(false);
          setBreakerNotice(msg);
          setPhaseBanner("Paused — Session Take-Profit target locked.");
          appendAudit({
            event: "BREAKER",
            symbol: "ALL",
            topologyCode: "TP",
            totalStake: 0,
            totalReturn: 0,
            netPnl: summaryAfter.netPnl,
            evPct: 0,
            summary: msg,
          });
          return;
        }

        setPhaseBanner(
          armedRef.current
            ? `Settled ${roundNet >= 0 ? "+" : ""}$${roundNet.toFixed(2)} — synthesizing next optimal topology across 12 markets…`
            : `Settled ${roundNet >= 0 ? "+" : ""}$${roundNet.toFixed(2)} — ready.`,
        );
        return;
      }

      // Live Mid-Flight Session Ratchet Check across all legs
      const realizedSoFar = roundProfitsRef.current.reduce((a, b) => a + b, 0);
      const openMtmNet = round2(
        nextLegs.reduce(
          (s, l) => s + (l.isSold ? l.settledProfit : l.bidPrice - l.buyPrice),
          0,
        ),
      );
      const liveTotalSessionPnl = round2(realizedSoFar + openMtmNet);
      if (liveTotalSessionPnl > sessionPeakPnlRef.current) {
        sessionPeakPnlRef.current = liveTotalSessionPnl;
        setSessionPeakPnl(liveTotalSessionPnl);
      }

      // 0. Round-Wide 1:1 Base-Stake Profit Lock (+$0.35): closes all eligible open legs simultaneously!
      const lockTargetUsd = oneToOneLockRef.current ? round2(baseStakeRef.current) : null;
      if (lockTargetUsd !== null && openMtmNet >= lockTargetUsd - 1e-6 && session) {
        const sellableIndices: number[] = [];
        for (let i = 0; i < nextLegs.length; i += 1) {
          const l = nextLegs[i];
          const guardOk =
            l.isValidToSell &&
            !l.isSold &&
            !l.sellInFlight &&
            (l.spec.contractType === "ACCU" ||
              (l.spec.durationUnit === "t" ? l.remainingTicks > 1 : l.remainingSeconds > 2));
          if (guardOk) sellableIndices.push(i);
        }
        if (sellableIndices.length > 0) {
          const lockNote = `1:1 Stake Lock banked +$${openMtmNet.toFixed(2)} (target +$${lockTargetUsd.toFixed(2)}) before reversal.`;
          for (const idx of sellableIndices) {
            nextLegs[idx] = { ...nextLegs[idx], sellInFlight: true, exitNote: lockNote };
          }
          activeRoundRef.current = nextRound;
          setActiveRound(nextRound);
          setPhaseBanner(lockNote);

          appendAudit({
            event: "RATCHET_EXIT",
            symbol: round.symbol,
            topologyCode: round.blueprint.topologyCode,
            totalStake: round2(sellableIndices.reduce((s, idx) => s + nextLegs[idx].buyPrice, 0)),
            totalReturn: round2(sellableIndices.reduce((s, idx) => s + nextLegs[idx].bidPrice, 0)),
            netPnl: openMtmNet,
            evPct: round.valuation.evPct,
            summary: lockNote,
          });

          for (const idx of sellableIndices) {
            const cid = nextLegs[idx].contractId;
            void session.sell(cid, 0).catch((err: unknown) => {
              const msg = err instanceof Error ? err.message : String(err);
              const curR = activeRoundRef.current;
              if (curR) {
                const li = curR.legs.findIndex((x) => x.contractId === cid);
                if (li >= 0) {
                  curR.legs[li].sellInFlight = false;
                  setActiveRound({ ...curR, legs: [...curR.legs] });
                }
              }
              if (!isBenignSellError(msg)) onNotice(msg, "bad");
            });
          }
          return;
        }
      }

      // Evaluate Mid-Flight Optimal Stopping / 1:1 Lock / Uncapped Ratchet / Phase-2 Subordinate Salvage on updatedLeg
      if (!updatedLeg.isSold && !updatedLeg.sellInFlight && session) {
        const shieldLeg = nextLegs.find((l) => l.spec.role === "shield_notouch");
        const companionShieldWon = Boolean(shieldLeg && shieldLeg.isSold && shieldLeg.settledProfit > 0);

        const exitDec = evaluateApexLegExit({
          role: updatedLeg.spec.role,
          contractType: updatedLeg.spec.contractType,
          duration: updatedLeg.spec.duration,
          durationUnit: updatedLeg.spec.durationUnit,
          buyPrice,
          payout,
          bidPrice,
          peakBidPrice,
          isValidToSell: frame.isValidToSell,
          isSold: frame.isSold,
          sellInFlight: updatedLeg.sellInFlight,
          remainingTicks,
          remainingSeconds,
          entrySpot,
          currentSpot,
          barrierOffset: updatedLeg.spec.barrierOffset,
          polarity: updatedLeg.spec.polarity,
          companionShieldWon,
          oneToOneTargetUsd: lockTargetUsd,
          liveRoundNet: openMtmNet,
        });

        if (exitDec.shouldSell) {
          updatedLeg.sellInFlight = true;
          updatedLeg.exitNote = exitDec.reason;
          nextRound.legs[legIndex] = updatedLeg;
          activeRoundRef.current = nextRound;
          setActiveRound(nextRound);
          setPhaseBanner(exitDec.reason);

          appendAudit({
            event:
              exitDec.trigger === "one_to_one_lock" ||
              exitDec.trigger === "ratchet_lock" ||
              exitDec.trigger === "theta_harvest"
                ? "RATCHET_EXIT"
                : "SALVAGE",
            symbol: round.symbol,
            topologyCode: round.blueprint.topologyCode,
            totalStake: buyPrice,
            totalReturn: bidPrice,
            netPnl: round2(bidPrice - buyPrice),
            evPct: round.valuation.evPct,
            summary: exitDec.reason,
          });

          void session.sell(updatedLeg.contractId, 0).catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err);
            const curR = activeRoundRef.current;
            if (curR) {
              const li = curR.legs.findIndex((x) => x.contractId === updatedLeg.contractId);
              if (li >= 0) {
                curR.legs[li].sellInFlight = false;
                setActiveRound({ ...curR, legs: [...curR.legs] });
              }
            }
            if (!isBenignSellError(msg)) onNotice(msg, "bad");
          });
          return;
        }
      }

      activeRoundRef.current = nextRound;
      setActiveRound(nextRound);
    },
    [appendAudit, onNotice, publishRows, recomputeBlueprint, sessionRef],
  );

  useEffect(() => {
    bindContractListener(handleContractFrame);
    return () => bindContractListener(null);
  }, [bindContractListener, handleContractFrame]);

  useEffect(() => {
    if (!bindNavigationGuard) return;
    bindNavigationGuard(() =>
      activeRoundRef.current
        ? "Apex Symphony has an active multi-leg round open — flatten or wait a few seconds for settlement before leaving."
        : null,
    );
    return () => bindNavigationGuard(null);
  }, [bindNavigationGuard]);

  // FLATTEN ALL Emergency Exit
  const handleFlattenAll = useCallback(() => {
    armedRef.current = false;
    setArmed(false);
    const session = sessionRef.current;
    const round = activeRoundRef.current;
    let soldCount = 0;

    if (round && session) {
      const nextLegs = round.legs.map((leg) => {
        const safeGuard =
          leg.isValidToSell &&
          !leg.isSold &&
          !leg.sellInFlight &&
          (leg.spec.contractType === "ACCU" ||
            (leg.spec.durationUnit === "t" ? leg.remainingTicks > 1 : leg.remainingSeconds > 2));
        if (!safeGuard) return leg;
        soldCount += 1;
        void session.sell(leg.contractId, 0).catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          if (!isBenignSellError(msg)) onNotice(msg, "bad");
        });
        return { ...leg, sellInFlight: true, exitNote: "FLATTEN ALL emergency exit" };
      });
      const updated = { ...round, legs: nextLegs };
      activeRoundRef.current = updated;
      setActiveRound(updated);
    }

    setPhaseBanner(
      soldCount > 0
        ? `FLATTEN ALL: Disarmed & dispatched market resale on ${soldCount} live leg(s).`
        : "FLATTEN ALL: Auto-execution disarmed immediately.",
    );
    appendAudit({
      event: "FLATTEN",
      symbol: round?.symbol ?? "ALL",
      topologyCode: "EMERGENCY",
      totalStake: 0,
      totalReturn: 0,
      netPnl: 0,
      evPct: 0,
      summary: `Operator triggered FLATTEN ALL (${soldCount} eligible leg(s) sold).`,
    });
  }, [appendAudit, onNotice, sessionRef]);

  // 12-Market Concurrent Seed & Live Tick Streaming
  useEffect(() => {
    const session = sessionRef.current;
    if (!connected || !session) {
      if (armedRef.current) {
        armedRef.current = false;
        setArmed(false);
        setPhaseBanner("Paused — Deriv connection closed.");
      }
      return;
    }

    const gen = ++streamGenRef.current;
    const prevTickAny = session.onTickAny;

    session.onTickAny = (sym: string, tick: Tick) => {
      prevTickAny?.(sym, tick);
      if (!APEX_SYMBOLS.includes(sym)) return;

      const prev = historiesRef.current.get(sym) ?? [];
      historiesRef.current.set(sym, [...prev.slice(-139), tick]);

      const round = activeRoundRef.current;
      if (round && round.symbol === sym) {
        round.currentSpot = tick.quote;
        round.legs = round.legs.map((l) =>
          l.isSold
            ? l
            : {
                ...l,
                ticksObserved: l.ticksObserved + 1,
                remainingTicks:
                  l.spec.durationUnit === "t"
                    ? Math.max(0, l.spec.duration - (l.ticksObserved + 1))
                    : l.remainingTicks,
              },
        );
      }

      recomputeBlueprint(sym);
      publishRows();
    };

    const startMarket = async (sym: string) => {
      if (!aliveRef.current || gen !== streamGenRef.current) return;

      if (!capsRef.current.has(sym) && !capsLoadingRef.current.has(sym)) {
        capsLoadingRef.current.add(sym);
        session
          .contractsFor(sym)
          .then((offers: ContractOffer[]) => {
            if (!aliveRef.current || gen !== streamGenRef.current) return;
            capsRef.current.set(sym, extractApexCapabilities(sym, offers));
            recomputeBlueprint(sym);
            publishRows();
          })
          .catch((err: unknown) => {
            if (!isRateLimit(err)) {
              errorsRef.current.set(sym, (err instanceof Error ? err.message : String(err)).slice(0, 64));
            }
          })
          .finally(() => {
            capsLoadingRef.current.delete(sym);
          });
      }

      try {
        const hist = await session.history(sym, APEX_SEED_TICKS, "ticks");
        if (!aliveRef.current || gen !== streamGenRef.current) return;
        historiesRef.current.set(sym, mergeTicks(historiesRef.current.get(sym) ?? [], hist));
        recomputeBlueprint(sym);
        publishRows();
      } catch {
        // Live stream warms within 25 ticks
      }

      try {
        const subId = await session.subscribeTicksFor(sym);
        if (!aliveRef.current || gen !== streamGenRef.current) {
          if (subId) void session.forget(subId).catch(() => undefined);
          return;
        }
        if (subId) subIdsRef.current.set(sym, subId);
      } catch (err) {
        if (!(err instanceof DerivError && err.code === "AlreadySubscribed")) {
          errorsRef.current.set(sym, (err instanceof Error ? err.message : String(err)).slice(0, 64));
        }
      }
    };

    APEX_INTERLEAVED_SYMBOLS.forEach((sym, idx) => {
      if (idx === 0) {
        void startMarket(sym);
      } else {
        const tid = window.setTimeout(() => {
          staggerTimersRef.current = staggerTimersRef.current.filter((x) => x !== tid);
          void startMarket(sym);
        }, idx * APEX_STAGGER_MS);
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
  }, [accountId, connected, publishRows, recomputeBlueprint, sessionRef]);

  // Round-robin Multi-Topology Proposal Scanner & Autonomous Dispatcher
  useEffect(() => {
    if (!connected) return;

    const interval = window.setInterval(async () => {
      if (!connectedRef.current || quoteBusyRef.current || execBusyRef.current) return;
      if (activeRoundRef.current !== null) return;

      const candidates = APEX_INTERLEAVED_SYMBOLS.filter((sym) => blueprintsRef.current.has(sym));
      if (candidates.length === 0) return;

      const idx = quoteCursorRef.current % candidates.length;
      quoteCursorRef.current += 1;
      const sym = candidates[idx];
      const bp = blueprintsRef.current.get(sym);
      if (!bp) return;

      quoteBusyRef.current = true;
      try {
        const quoted = await priceBlueprintWithHygiene(bp);
        if (quoted) {
          quotesRef.current.set(sym, quoted);
          publishRows();
        }

        if (
          armedRef.current &&
          activeRoundRef.current === null &&
          Date.now() >= cooldownUntilRef.current
        ) {
          const now = Date.now();
          let best: CachedApexQuote | null = null;
          let highestAny: CachedApexQuote | null = null;
          let freshCount = 0;
          for (const s of APEX_INTERLEAVED_SYMBOLS) {
            if (!blueprintsRef.current.has(s)) continue;
            const c = quotesRef.current.get(s);
            if (!c || now - c.fetchedAt > APEX_QUOTE_TTL_MS) continue;
            if (topologyFilterRef.current !== "auto" && c.blueprint.topology !== topologyFilterRef.current) continue;
            freshCount += 1;
            if (!highestAny || c.valuation.evPct > highestAny.valuation.evPct) {
              highestAny = c;
            }
            if (!c.valuation.qualifies) continue;
            if (!best || c.valuation.evPerSec > best.valuation.evPerSec) {
              best = c;
            }
          }
          if (best) {
            await executeApexRound(best.blueprint.symbol, "auto");
          } else if (highestAny && activeRoundRef.current === null) {
            setPhaseBanner(
              `AUTO-EXEC: ARMED (${freshCount}/12 quoted) — top live edge ${highestAny.valuation.evPct >= 0 ? "+" : ""}${highestAny.valuation.evPct.toFixed(1)}% on ${highestAny.blueprint.symbol} (${highestAny.blueprint.topologyCode}); awaiting >= +${minEvPctRef.current.toFixed(1)}% gate…`,
            );
          }
        }
      } finally {
        quoteBusyRef.current = false;
      }
    }, APEX_QUOTE_INTERVAL_MS);

    return () => window.clearInterval(interval);
  }, [connected, executeApexRound, priceBlueprintWithHygiene, publishRows]);

  useEffect(() => {
    setRealOk(false);
    if (armedRef.current) {
      armedRef.current = false;
      setArmed(false);
      setPhaseBanner("Paused — account changed.");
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
      setPhaseBanner("AUTO-EXEC: PAUSED — 12-market Cross-Physics synthesizer remains warm.");
      return;
    }
    if (!connected) {
      onConnect();
      return;
    }
    if (accountKind === "real" && !realOk) {
      setRealConfirmText("");
      setRealModalOpen(true);
      return;
    }
    setBreakerNotice(null);
    ratchetAnchorPnlRef.current = sessionSummary.netPnl;
    sessionPeakPnlRef.current = sessionSummary.netPnl;
    setRatchetAnchorPnl(sessionSummary.netPnl);
    setSessionPeakPnl(sessionSummary.netPnl);
    cooldownUntilRef.current = 0;
    armedRef.current = true;
    setArmed(true);
    setPhaseBanner(
      "AUTO-EXEC: ARMED — synthesizing optimal Subordinate, Hybrid, Merton & House-Vault topologies.",
    );

    // Immediately fire if a fresh qualified quote is already warm in cache
    if (activeRoundRef.current === null && !execBusyRef.current) {
      const now = Date.now();
      let best: CachedApexQuote | null = null;
      for (const s of APEX_INTERLEAVED_SYMBOLS) {
        if (!blueprintsRef.current.has(s)) continue;
        const c = quotesRef.current.get(s);
        if (!c || now - c.fetchedAt > APEX_QUOTE_TTL_MS) continue;
        if (topologyFilterRef.current !== "auto" && c.blueprint.topology !== topologyFilterRef.current) continue;
        if (!c.valuation.qualifies) continue;
        if (!best || c.valuation.evPerSec > best.valuation.evPerSec) {
          best = c;
        }
      }
      if (best) {
        void executeApexRound(best.blueprint.symbol, "auto");
      }
    }
  }, [accountKind, armed, connected, executeApexRound, onConnect, realOk, sessionSummary.netPnl]);

  const handleToggleOneToOneLock = useCallback(() => {
    const next = !oneToOneLockRef.current;
    oneToOneLockRef.current = next;
    setOneToOneLock(next);
    const targetUsd = round2(baseStakeRef.current);

    if (!next) {
      setPhaseBanner(`1:1 +$${targetUsd.toFixed(2)} Profit Lock OFF — Uncapped High-Water-Mark Ratchet active.`);
      return;
    }

    // If a live round is ALREADY at >= +$0.35 (1:1 base stake) right when toggled ON, close immediately!
    const round = activeRoundRef.current;
    const session = sessionRef.current;
    if (round && session) {
      const liveRoundNet = round2(
        round.legs.reduce((s, l) => s + (l.isSold ? l.settledProfit : l.bidPrice - l.buyPrice), 0),
      );
      if (liveRoundNet >= targetUsd - 1e-6) {
        let soldNow = 0;
        const lockNote = `1:1 Stake Lock banked +$${liveRoundNet.toFixed(2)} (target +$${targetUsd.toFixed(2)}) immediately on toggle.`;
        const nextLegs = round.legs.map((leg) => {
          const guardOk =
            leg.isValidToSell &&
            !leg.isSold &&
            !leg.sellInFlight &&
            (leg.spec.contractType === "ACCU" ||
              (leg.spec.durationUnit === "t" ? leg.remainingTicks > 1 : leg.remainingSeconds > 2));
          if (!guardOk) return leg;
          soldNow += 1;
          void session.sell(leg.contractId, 0).catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err);
            if (!isBenignSellError(msg)) onNotice(msg, "bad");
          });
          return { ...leg, sellInFlight: true, exitNote: lockNote };
        });
        if (soldNow > 0) {
          const updated = { ...round, legs: nextLegs };
          activeRoundRef.current = updated;
          setActiveRound(updated);
          setPhaseBanner(lockNote);
          appendAudit({
            event: "RATCHET_EXIT",
            symbol: round.symbol,
            topologyCode: round.blueprint.topologyCode,
            totalStake: 0,
            totalReturn: 0,
            netPnl: liveRoundNet,
            evPct: round.valuation.evPct,
            summary: lockNote,
          });
          return;
        }
      }
    }

    setPhaseBanner(
      `1:1 +$${targetUsd.toFixed(2)} Profit Lock ARMED — trades auto-close at +$${targetUsd.toFixed(2)} (1:1 base stake) before reversal.`,
    );
  }, [appendAudit, onNotice, sessionRef]);

  const handleResetSession = useCallback(() => {
    armedRef.current = false;
    setArmed(false);
    roundProfitsRef.current = [];
    setRoundProfits([]);
    sessionPeakPnlRef.current = 0;
    ratchetAnchorPnlRef.current = 0;
    setSessionPeakPnl(0);
    setRatchetAnchorPnl(0);
    setAuditLogs([]);
    setBreakerNotice(null);
    for (const s of APEX_SYMBOLS) recomputeBlueprint(s);
    publishRows();
    setPhaseBanner("Session ledger reset — Principal Fortress active (Ω-4 House Vault locked until +$0.75).");
  }, [publishRows, recomputeBlueprint]);

  const handleExportCsv = useCallback(() => {
    if (typeof window === "undefined" || auditLogs.length === 0) return;
    const csv = buildApexAuditCsv(auditLogs);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `apex-symphony-audit-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }, [auditLogs]);

  const warmCount = useMemo(() => rows.filter((r) => r.ready).length, [rows]);
  const pricedCount = useMemo(() => rows.filter((r) => r.valuation !== null).length, [rows]);

  // Build state for centerpiece 60fps ApexSymphonyCanvas
  const canvasState = useMemo<ApexCanvasState | null>(() => {
    if (activeRound) {
      const hist = historiesRef.current.get(activeRound.symbol) ?? [];
      const phase = phasesRef.current.get(activeRound.symbol);
      const liveNet = round2(
        activeRound.legs.reduce(
          (s, l) => s + (l.isSold ? l.settledProfit : l.bidPrice - l.buyPrice),
          0,
        ),
      );
      const bestLegPeak = Math.max(...activeRound.legs.map((l) => l.peakBidPrice - l.buyPrice), 0);
      const matchLeg = activeRound.blueprint.legs.find((l) => l.contractType === "DIGITMATCH");
      return {
        symbol: activeRound.symbol,
        topology: activeRound.blueprint.topology,
        topologyCode: activeRound.blueprint.topologyCode,
        spot: activeRound.currentSpot,
        entrySpot: activeRound.entrySpot,
        pipSize: activeRound.blueprint.pipSize,
        sigmaBaseline: activeRound.blueprint.sigmaBaseline,
        sigmaShrunk: activeRound.blueprint.sigmaShrunk,
        innerOffset: activeRound.blueprint.innerOffset,
        outerOffset: activeRound.blueprint.outerOffset,
        polarity: activeRound.blueprint.polarity,
        shortHorizonSec: activeRound.blueprint.shortHorizonSec,
        longHorizonSec: activeRound.blueprint.longHorizonSec,
        evPct: activeRound.valuation.evPct,
        bestCaseNet: activeRound.valuation.bestCaseNet,
        zeroDoubleLoss: activeRound.valuation.zeroDoubleLossGuaranteed,
        lastDigit: phase?.digitState.lastDigit ?? 5,
        entropyBits: phase?.digitState.entropyBits ?? 3.2,
        shieldOver2: activeRound.blueprint.polarity > 0,
        targetMatchDigit: matchLeg?.barrier ? Number(matchLeg.barrier) : null,
        houseVaultUnlocked: sessionSummary.houseVaultUnlocked,
        isLiveRound: true,
        liveNetPnl: liveNet,
        ratchetFloorPnl: oneToOneLock ? round2(baseStake) : computeApexTicketRatchetFloor(bestLegPeak),
        recentSpots: hist.map((t) => t.quote),
      };
    }

    const row =
      rows.find((r) => r.symbol === focusedSymbol && r.blueprint) ??
      rows.find((r) => r.valuation?.qualifies) ??
      rows.find((r) => r.blueprint !== null) ??
      null;
    if (!row || !row.blueprint || !row.phase || row.spot === null) return null;

    const hist = historiesRef.current.get(row.symbol) ?? [];
    const matchLeg = row.blueprint.legs.find((l) => l.contractType === "DIGITMATCH");
    return {
      symbol: row.symbol,
      topology: row.blueprint.topology,
      topologyCode: row.blueprint.topologyCode,
      spot: row.spot,
      entrySpot: row.spot,
      pipSize: row.pipSize,
      sigmaBaseline: row.blueprint.sigmaBaseline,
      sigmaShrunk: row.blueprint.sigmaShrunk,
      innerOffset: row.blueprint.innerOffset,
      outerOffset: row.blueprint.outerOffset,
      polarity: row.blueprint.polarity,
      shortHorizonSec: row.blueprint.shortHorizonSec,
      longHorizonSec: row.blueprint.longHorizonSec,
      evPct: row.valuation?.evPct ?? 0,
      bestCaseNet: row.valuation?.bestCaseNet ?? 0.5,
      zeroDoubleLoss: row.valuation?.zeroDoubleLossGuaranteed ?? row.blueprint.topology === "subordinate_scissors",
      lastDigit: row.phase.digitState.lastDigit,
      entropyBits: row.phase.digitState.entropyBits,
      shieldOver2: row.blueprint.polarity > 0,
      targetMatchDigit: matchLeg?.barrier ? Number(matchLeg.barrier) : null,
      houseVaultUnlocked: sessionSummary.houseVaultUnlocked,
      isLiveRound: false,
      liveNetPnl: 0,
      ratchetFloorPnl: oneToOneLock ? round2(baseStake) : null,
      recentSpots: hist.map((t) => t.quote),
    };
  }, [activeRound, baseStake, focusedSymbol, oneToOneLock, rows, sessionSummary.houseVaultUnlocked]);

  const focusedRow = useMemo(
    () => rows.find((r) => r.symbol === (canvasState?.symbol ?? focusedSymbol)) ?? rows[0],
    [canvasState?.symbol, focusedSymbol, rows],
  );

  return (
    <section className="w-full max-w-[100vw] overflow-x-hidden px-3 py-3 sm:px-5">
      <div className="mx-auto max-w-5xl space-y-3.5">
        {!connected ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
            <span>Connect your Deriv Options session to awaken the 12-market Cross-Physics Synthesis Engine.</span>
            <button
              type="button"
              onClick={onConnect}
              className="rounded-lg bg-amber-400 px-3 py-1.5 font-semibold text-slate-950"
            >
              Connect Deriv
            </button>
          </div>
        ) : null}

        {/* Crowning Hero & Master Operator Deck */}
        <article className="rounded-2xl border border-slate-800 bg-gradient-to-br from-slate-900 via-slate-900/95 to-indigo-950/35 p-3.5 shadow-xl">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider">
                <span className="rounded border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-amber-300">
                  Page 11 · Crowning Magnum Opus
                </span>
                <span className="rounded border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-emerald-300">
                  4-Topology Cross-Physics Synthesis
                </span>
              </div>
              <h2 className="mt-1.5 text-base font-bold tracking-tight text-slate-100 sm:text-lg">
                THE APEX SYMPHONY ENGINE
              </h2>
              <p className="mt-0.5 max-w-2xl text-[11px] leading-relaxed text-slate-300">
                Unifies Subordinate Stopping-Time Immunity (Ω-1), Barrier × Low-Vig Digit Smashups (Ω-2), Merton Jump-Diffusion Skew (Ω-3), and House-Money Quantum Vault Cannons (Ω-4) across 1HZ*, R_*, and JD* synthetic processes.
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
                {warmCount}/12 warm (~{APEX_WARM_TICKS}t) · {pricedCount}/12 synthesized
              </span>
            </div>
          </div>

          {/* Primary Action Bar */}
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-800/80 pt-3">
            <button
              type="button"
              onClick={handleToggleArmed}
              className={
                "rounded-xl px-3.5 py-2 text-xs font-bold tracking-wide transition " +
                (armed
                  ? "bg-amber-400 text-slate-950 shadow-[0_0_18px_rgba(251,191,36,0.35)]"
                  : "border border-amber-400/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25")
              }
            >
              {armed ? "AUTO-EXEC: ARMED" : "AUTO-EXEC: PAUSED"}
            </button>

            <button
              type="button"
              onClick={handleToggleOneToOneLock}
              aria-pressed={oneToOneLock}
              className={
                "rounded-xl px-3 py-2 text-xs font-bold tracking-wide transition " +
                (oneToOneLock
                  ? "bg-emerald-400 text-slate-950 shadow-[0_0_16px_rgba(52,211,153,0.35)]"
                  : "border border-emerald-500/45 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20")
              }
            >
              {`1:1 +$${baseStake.toFixed(2)} LOCK: ${oneToOneLock ? "ON" : "OFF"}`}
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
              onClick={() => setShowTheorems((v) => !v)}
              className="rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-2 text-[11px] text-slate-300 hover:border-slate-500"
            >
              {showTheorems ? "Hide Synthesis Proofs" : "Inspect 4 Topologies"}
            </button>

            <span
              className={
                "ml-auto rounded-lg border px-2.5 py-1 font-mono text-[10px] font-semibold " +
                (sessionSummary.houseVaultUnlocked
                  ? "border-amber-400/50 bg-amber-500/15 text-amber-200"
                  : "border-emerald-500/30 bg-slate-950 text-emerald-300")
              }
            >
              {sessionSummary.houseVaultUnlocked
                ? `Ω-4 HOUSE VAULT UNLOCKED (+$${sessionSummary.netPnl.toFixed(2)})`
                : `PRINCIPAL FORTRESS (Ω-4 unlocks at +$${APEX_HOUSE_CANNON_UNLOCK_USD.toFixed(2)})`}
            </span>
          </div>

          <div role="status" className="mt-2 text-[11px] text-slate-300">
            {phaseBanner}
          </div>

          {breakerNotice ? (
            <div className="mt-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              {breakerNotice}
            </div>
          ) : null}

          {showTheorems ? (
            <div className="mt-3 grid gap-2 rounded-xl border border-slate-800 bg-slate-950/90 p-3 text-[11px] leading-relaxed text-slate-300 sm:grid-cols-2">
              {(Object.keys(APEX_TOPOLOGY_META) as ApexTopologyId[]).map((tid) => {
                const info = APEX_TOPOLOGY_META[tid];
                return (
                  <div key={tid} className="rounded-lg border border-slate-800/80 bg-slate-900/60 p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-amber-300">
                        {info.code} · {info.name}
                      </span>
                      <span className="text-[9.5px] text-emerald-300">{info.badge}</span>
                    </div>
                    <p className="mt-1 text-slate-400">{info.thesis}</p>
                  </div>
                );
              })}
            </div>
          ) : null}
        </article>

        {/* Centerpiece 60fps Phase-Manifold & Combinatorial Digit-Ring Visualizer */}
        <article className="rounded-2xl border border-slate-800 bg-slate-900/85 p-3.5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-1">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
              60fps Cross-Physics Stopping Manifold &amp; 10-Digit Entropy Ring · {focusedRow?.symbol}
            </h3>
            <span className="text-[10px] text-slate-400">
              Tap any of the 12 synthetic markets below to inspect its synthesized topology
            </span>
          </div>

          <ApexSymphonyCanvas state={canvasState} />

          {focusedRow?.blueprint && focusedRow.phase ? (
            <div className="mt-2.5 grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2">
                <div className="text-[10px] text-slate-400">Active Topology</div>
                <div className="mt-0.5 font-mono font-bold text-amber-300">
                  {focusedRow.blueprint.topologyCode} · {focusedRow.blueprint.legs.length}-Leg
                </div>
                <div className="truncate text-[10px] text-slate-400">{focusedRow.blueprint.topologyName}</div>
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2">
                <div className="text-[10px] text-slate-400">Joint Expected Value</div>
                <div
                  className={
                    "mt-0.5 font-mono text-sm font-bold " +
                    ((focusedRow.valuation?.qualifies ?? false) ? "text-emerald-400" : "text-slate-200")
                  }
                >
                  {focusedRow.valuation
                    ? `${focusedRow.valuation.evPct >= 0 ? "+" : ""}${focusedRow.valuation.evPct.toFixed(2)}%`
                    : "quoting…"}
                </div>
                <div className="text-[10px] text-slate-400">
                  {focusedRow.valuation?.zeroDoubleLossGuaranteed
                    ? "0.00% Double-Loss Proved"
                    : `Gate: >= +${minEvPct.toFixed(1)}%`}
                </div>
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2">
                <div className="text-[10px] text-slate-400">Payoff Envelope</div>
                <div className="mt-0.5 font-mono font-semibold text-emerald-300">
                  {focusedRow.valuation
                    ? `Max +$${focusedRow.valuation.bestCaseNet.toFixed(2)} | Floor ${focusedRow.valuation.salvageAdjustedWorstNet >= 0 ? "+" : ""}$${focusedRow.valuation.salvageAdjustedWorstNet.toFixed(2)}`
                    : `Cost $${focusedRow.blueprint.totalStake.toFixed(2)}`}
                </div>
                <div className="text-[10px] text-slate-400">
                  {oneToOneLock
                    ? `1:1 Lock Armed (+$${baseStake.toFixed(2)})`
                    : "Uncapped Ratchet Active"}
                </div>
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2">
                <div className="text-[10px] text-slate-400">3D Phase Coordinates</div>
                <div className="mt-0.5 font-mono font-semibold text-sky-300">
                  ρ={focusedRow.phase.volRatio.toFixed(2)} · H={focusedRow.phase.cleanHurst.toFixed(2)}
                </div>
                <div className="text-[10px] text-slate-400">
                  Digit S_d={focusedRow.phase.digitState.entropyBits.toFixed(2)}b · Last [{focusedRow.phase.digitState.lastDigit}]
                </div>
              </div>
            </div>
          ) : null}
        </article>

        {/* Live Session Ledger & Active Multi-Leg Sequence Telemetry */}
        <article className="rounded-2xl border border-slate-800 bg-slate-900/85 p-3.5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
              Live Session Ledger &amp; Multi-Leg Sequence Telemetry
            </h3>
            <button
              type="button"
              onClick={handleResetSession}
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
                  (sessionSummary.netPnl > 0
                    ? "text-emerald-400"
                    : sessionSummary.netPnl < 0
                      ? "text-rose-400"
                      : "text-slate-100")
                }
              >
                {sessionSummary.netPnl >= 0 ? "+" : ""}${sessionSummary.netPnl.toFixed(2)}
              </div>
              {sessionRatchetEnabled && computeApexSessionRatchetFloor(sessionPeakPnl, ratchetAnchorPnl) !== null ? (
                <div className="mt-0.5 font-mono text-[9.5px] text-emerald-300">
                  Floor Locked: +${computeApexSessionRatchetFloor(sessionPeakPnl, ratchetAnchorPnl)!.toFixed(2)}
                </div>
              ) : null}
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2.5">
              <div className="text-[10px] text-slate-400">Rounds Won / Lost</div>
              <div className="mt-0.5 font-mono text-sm font-semibold text-slate-100">
                {sessionSummary.roundsWon}W / {sessionSummary.roundsLost}L ({sessionSummary.winRatePct}%)
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2.5">
              <div className="text-[10px] text-slate-400">Profit Factor</div>
              <div
                className={
                  "mt-0.5 font-mono text-sm font-semibold " +
                  ((sessionSummary.profitFactor ?? 0) >= 1.6 ? "text-emerald-400" : "text-slate-100")
                }
              >
                {sessionSummary.profitFactor !== null ? `${sessionSummary.profitFactor.toFixed(2)}×` : "—"}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2.5">
              <div className="text-[10px] text-slate-400">Max Drawdown</div>
              <div className="mt-0.5 font-mono text-sm font-semibold text-rose-300">
                -${sessionSummary.maxDrawdown.toFixed(2)}
              </div>
            </div>

            <div className="col-span-2 rounded-xl border border-slate-800 bg-slate-950/80 p-2.5 sm:col-span-1">
              <div className="text-[10px] text-slate-400">Sequence Lock</div>
              <div className="mt-0.5 font-mono text-sm font-semibold text-amber-300">
                {activeRound ? `${activeRound.legs.filter((l) => !l.isSold).length}/${activeRound.legs.length} Open` : "Flat / Ready"}
              </div>
            </div>
          </div>

          {activeRound ? (
            <div className="mt-2.5 space-y-1.5 rounded-xl border border-amber-400/40 bg-amber-500/10 p-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 font-semibold text-slate-100">
                <span>
                  Active Round #{activeRound.roundId} · {activeRound.blueprint.topologyCode}{" "}
                  {activeRound.symbol}
                </span>
                <div className="flex items-center gap-2">
                  {oneToOneLock ? (
                    <span className="rounded border border-emerald-400/50 bg-emerald-500/20 px-2 py-0.5 font-mono text-[10px] text-emerald-200">
                      1:1 Target +${baseStake.toFixed(2)} Armed
                    </span>
                  ) : null}
                  <span className="font-mono text-xs text-emerald-300">
                    Spot {activeRound.currentSpot.toFixed(decimalsForPip(activeRound.blueprint.pipSize))}
                  </span>
                </div>
              </div>
              {activeRound.legs.map((leg) => {
                const legNet = leg.isSold ? leg.settledProfit : round2(leg.bidPrice - leg.buyPrice);
                const rFloor = computeApexTicketRatchetFloor(round2(leg.peakBidPrice - leg.buyPrice));
                return (
                  <div
                    key={leg.contractId}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/90 px-2.5 py-1.5 text-[11px]"
                  >
                    <div>
                      <span className="font-semibold text-slate-200">
                        #{leg.contractId} · {leg.spec.label}
                      </span>
                      <span className="ml-2 font-mono text-[10px] text-slate-400">
                        {leg.isSold
                          ? "SETTLED"
                          : leg.spec.durationUnit === "t"
                            ? `${leg.remainingTicks}t left`
                            : `${Math.ceil(leg.remainingSeconds)}s left`}
                        {rFloor !== null && !leg.isSold ? ` · Ratchet +$${rFloor.toFixed(2)}` : ""}
                      </span>
                    </div>
                    <span className={"font-mono font-bold " + (legNet >= 0 ? "text-emerald-400" : "text-rose-400")}>
                      {legNet >= 0 ? "+" : ""}${legNet.toFixed(2)}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : null}
        </article>

        {/* Synthesis Mode Selector & Risk Governor Controls */}
        <article className="rounded-2xl border border-slate-800 bg-slate-900/85 p-3.5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
              Topology Synthesis Mode &amp; Risk Invariants
            </h3>
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-amber-200">
                <input
                  type="checkbox"
                  checked={houseCannonEnabled}
                  onChange={(e) => setHouseCannonEnabled(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-950 text-amber-400"
                />
                <span>Ω-4 House-Money Vault (Unlocks at &ge; +$0.75)</span>
              </label>

              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-emerald-200">
                <input
                  type="checkbox"
                  checked={oneToOneLock}
                  onChange={handleToggleOneToOneLock}
                  className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-950 text-emerald-400"
                />
                <span>1:1 Stake Profit Lock (+${baseStake.toFixed(2)})</span>
              </label>

              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-emerald-200">
                <input
                  type="checkbox"
                  checked={sessionRatchetEnabled}
                  onChange={(e) => setSessionRatchetEnabled(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-950 text-emerald-400"
                />
                <span>Uncapped High-Water-Mark Ratchet</span>
              </label>
            </div>
          </div>

          <div className="mb-2.5 flex flex-wrap gap-1.5 text-[11px]">
            {(
              [
                { id: "auto", label: "Apex Autopilot (Full Synthesis)" },
                { id: "subordinate_scissors", label: "Ω-1 Subordinate Scissors" },
                { id: "hybrid_cross_smash", label: "Ω-2 Barrier × Digit Smash" },
                { id: "merton_jump_skew", label: "Ω-3 JD* Merton Skew" },
                { id: "quantum_house_cannon", label: "Ω-4 House Vault Cannon" },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTopologyFilter(item.id)}
                className={
                  "rounded-lg px-2.5 py-1 font-medium transition " +
                  (topologyFilter === item.id
                    ? "border border-amber-400/50 bg-amber-500/20 text-amber-200"
                    : "border border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200")
                }
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <label className="rounded-xl border border-slate-800 bg-slate-950 p-2">
              <span className="block text-[10px] text-slate-400">Base Leg Stake ($)</span>
              <input
                type="number"
                step="0.05"
                min={APEX_BASE_STAKE}
                max={APEX_MAX_SINGLE_STAKE}
                value={baseStake}
                onChange={(e) =>
                  setBaseStake(clampApex(Number(e.target.value) || APEX_BASE_STAKE, APEX_BASE_STAKE, APEX_MAX_SINGLE_STAKE))
                }
                className="mt-1 w-full bg-transparent font-mono text-xs font-semibold text-slate-100 focus:outline-none"
              />
            </label>

            <label className="rounded-xl border border-slate-800 bg-slate-950 p-2">
              <span className="block text-[10px] text-slate-400">Min Joint EV Gate (%)</span>
              <input
                type="number"
                step="0.5"
                min="-5"
                max="25"
                value={minEvPct}
                onChange={(e) => setMinEvPct(clampApex(Number(e.target.value) || 0, -5, 25))}
                className="mt-1 w-full bg-transparent font-mono text-xs font-semibold text-emerald-300 focus:outline-none"
              />
            </label>

            <label className="rounded-xl border border-slate-800 bg-slate-950 p-2">
              <span className="block text-[10px] text-slate-400">Session SL ($)</span>
              <input
                type="number"
                step="0.35"
                min="0.35"
                max="100"
                value={stopLossUsd}
                onChange={(e) => setStopLossUsd(Math.max(0.35, Number(e.target.value) || APEX_DEFAULT_SL_USD))}
                className="mt-1 w-full bg-transparent font-mono text-xs font-semibold text-rose-300 focus:outline-none"
              />
            </label>

            <label className="rounded-xl border border-slate-800 bg-slate-950 p-2">
              <span className="block text-[10px] text-slate-400">Session TP ($)</span>
              <input
                type="number"
                step="0.35"
                min="0.35"
                max="200"
                value={takeProfitUsd}
                onChange={(e) => setTakeProfitUsd(Math.max(0.35, Number(e.target.value) || APEX_DEFAULT_TP_USD))}
                className="mt-1 w-full bg-transparent font-mono text-xs font-semibold text-emerald-300 focus:outline-none"
              />
            </label>
          </div>
        </article>

        {/* 12-Market Live Cross-Physics Synthesis Matrix */}
        <article className="rounded-2xl border border-slate-800 bg-slate-900/85 p-3.5">
          <div className="mb-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
              12-Market Multi-Physics Synthesis Matrix (1HZ* + R_* + JD*)
            </h3>
            <p className="text-[11px] text-slate-400">
              Tap any row to project its stopping-time &amp; digit manifold above, or click Fire Synthesis to execute immediately.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {rows.map((r) => {
              const dec = decimalsForPip(r.pipSize);
              const val = r.valuation;
              const selected = r.symbol === (canvasState?.symbol ?? focusedSymbol);

              return (
                <div
                  key={r.symbol}
                  onClick={() => setFocusedSymbol(r.symbol)}
                  className={
                    "cursor-pointer rounded-xl border p-2.5 transition " +
                    (selected
                      ? "border-amber-400/50 bg-slate-950"
                      : "border-slate-800 bg-slate-950/75 hover:border-slate-700")
                  }
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-bold text-slate-100">{r.symbol}</span>
                        {r.blueprint ? (
                          <span className="rounded border border-amber-400/30 bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-bold text-amber-300">
                            {r.blueprint.topologyCode}
                          </span>
                        ) : null}
                        <span
                          className={
                            "rounded px-1.5 py-0.5 font-mono text-[9px] " +
                            (r.ready ? "bg-emerald-500/15 text-emerald-300" : "bg-slate-800 text-slate-400")
                          }
                        >
                          {r.ready ? "WARM" : `${r.samples}/${APEX_WARM_TICKS}t`}
                        </span>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11px] text-slate-300">
                        Spot {r.spot !== null ? r.spot.toFixed(dec) : "—"}
                        {r.blueprint
                          ? ` · ${r.blueprint.legs.map((l) => l.contractType).join("+")} ($${r.blueprint.totalStake.toFixed(2)})`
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
                        <div className="text-[9.5px] text-slate-400">
                          {val ? `Max +$${val.bestCaseNet.toFixed(2)}` : ""}
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={!r.blueprint || !connected || activeRound !== null}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          void executeApexRound(r.symbol, "manual");
                        }}
                        className="rounded-lg bg-amber-400 px-2.5 py-1.5 text-[11px] font-bold text-slate-950 hover:bg-amber-300 disabled:opacity-40"
                      >
                        Fire
                      </button>
                    </div>
                  </div>

                  {r.blueprint ? (
                    <div className="mt-1.5 truncate border-t border-slate-800/80 pt-1 text-[10px] text-slate-400">
                      {r.errorNote ? `Note: ${r.errorNote}` : r.blueprint.rationale}
                    </div>
                  ) : r.errorNote ? (
                    <div className="mt-1.5 truncate border-t border-slate-800/80 pt-1 text-[10px] text-amber-300">
                      {r.errorNote}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </article>

        {/* Audit Log + Export CSV */}
        <article className="rounded-2xl border border-slate-800 bg-slate-900/85 p-3.5">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
              Synthesis &amp; Execution Audit Log ({auditLogs.length})
            </h3>
            <button
              type="button"
              disabled={auditLogs.length === 0}
              onClick={handleExportCsv}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:border-amber-400 disabled:opacity-40"
            >
              Export CSV
            </button>
          </div>

          {auditLogs.length === 0 ? (
            <p className="text-xs text-slate-400">
              No synthesis rounds recorded yet — arm Autopilot or click Fire on any warm market row.
            </p>
          ) : (
            <div className="max-h-60 space-y-1.5 overflow-y-auto pr-1">
              {auditLogs.slice(0, 60).map((item) => (
                <div
                  key={item.id}
                  className="rounded-lg border border-slate-800/80 bg-slate-950/80 px-2.5 py-1.5 text-[11px]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="font-semibold text-slate-200">
                      [{item.event}] {item.topologyCode} · {item.symbol}
                    </span>
                    <span className="font-mono text-[10px] text-slate-400">
                      {item.netPnl !== 0 ? `${item.netPnl >= 0 ? "+" : ""}$${item.netPnl.toFixed(2)} · ` : ""}
                      {item.timestampIso.slice(11, 19)}
                    </span>
                  </div>
                  <div className="mt-0.5 text-slate-400">{item.summary}</div>
                </div>
              ))}
            </div>
          )}
        </article>
      </div>

      {/* Real Account Safety Confirmation */}
      {realModalOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm real account execution"
        >
          <div className="w-full max-w-md space-y-3 rounded-2xl border border-rose-500/40 bg-slate-900 p-4 text-xs text-slate-200">
            <h3 className="text-sm font-bold text-rose-300">Arm Apex Symphony on Real Account ({accountId})?</h3>
            <p className="text-slate-300">
              Zero Martingale &amp; Principal Fortress are enforced (Ω-4 House Vault remains locked until Session Net P&amp;L &ge; +$0.75; Session SL -${stopLossUsd.toFixed(2)}). Type <strong>REAL</strong> to confirm.
            </p>
            <input
              type="text"
              value={realConfirmText}
              onChange={(e) => setRealConfirmText(e.target.value)}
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
                disabled={realConfirmText.trim().toUpperCase() !== "REAL"}
                onClick={() => {
                  setRealOk(true);
                  setRealModalOpen(false);
                  ratchetAnchorPnlRef.current = sessionSummary.netPnl;
                  sessionPeakPnlRef.current = sessionSummary.netPnl;
                  setRatchetAnchorPnl(sessionSummary.netPnl);
                  setSessionPeakPnl(sessionSummary.netPnl);
                  armedRef.current = true;
                  setArmed(true);
                  setPhaseBanner("AUTO-EXEC: ARMED on REAL account.");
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
