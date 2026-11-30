/**
 * Page 05 — The SMC × Squeeze Vault Engine (#/squeeze-ignition).
 *
 * Replaces Time Collar with a Small-Account Growth Engine combining:
 * - John Carter's TTM Volatility Squeeze (Bollinger 20,2 inside Keltner 20,1.5 + LinReg Momentum)
 * - ICT / Smart Money Liquidity Sweeps (BSL/SSL Stop-Hunts) & Fair Value Gap (FVG) Displacement
 * - EMA-9 / EMA-21 Trend Ribbon + Wilder RSI-14 Exhaustion Guard
 * - 3-Step "Gear-Shift House-Money Vault Ladder" (Zero Martingale: $0.35 Step-1 5t Door ->
 *   94%-House-Money Step-2 8t ONETOUCH Rocket -> Vault-Locked Step-3 Finale!).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";
import type { Account, ContractOffer, DerivSession, Quote, QuoteRequest, SymbolInfo, Tick } from "@/deriv";
import { DerivError, isRateLimit } from "@/deriv";
import SqueezeIgnitionCanvas from "@/components/SqueezeIgnitionCanvas";
import {
  SQUEEZE_BASE_STAKE,
  SQUEEZE_COOLDOWN_MS,
  SQUEEZE_DEFAULT_MAX_STEPS,
  SQUEEZE_DEFAULT_MIN_SCORE,
  SQUEEZE_DEFAULT_SL_USD,
  SQUEEZE_DEFAULT_TP_USD,
  SQUEEZE_DEFAULT_VAULT_LOCK_PCT,
  SQUEEZE_INTERLEAVED_SYMBOLS,
  SQUEEZE_MAX_BASE_STAKE,
  SQUEEZE_QUOTE_INTERVAL_MS,
  SQUEEZE_QUOTE_TTL_MS,
  SQUEEZE_SEED_TICKS,
  SQUEEZE_STAGGER_MS,
  SQUEEZE_SYMBOLS,
  SQUEEZE_UNIVERSE,
  SQUEEZE_WARM_TICKS,
  SQUEEZE_WEAPON_META,
  advanceVaultLadderOnSettlement,
  analyzeSqueezeConfluence,
  buildSqueezeAuditCsv,
  buildSqueezeBlueprint,
  clampSq,
  computeSqueezeSessionSummary,
  computeVaultLadderAllocation,
  decimalsForPip,
  defaultSqueezeCapabilities,
  evaluateSqueezeQuotes,
  extractSqueezeCapabilities,
  round2,
  sanitizeSqueezeBarrier,
} from "@/utils/squeezeIgnitionMath";
import type {
  SqueezeAuditEntry,
  SqueezeBlueprint,
  SqueezeLegSpec,
  SqueezeSymbolCaps,
  SqueezeTelemetry,
  SqueezeValuation,
  SqueezeWeaponId,
  VaultLadderState,
} from "@/utils/squeezeIgnitionMath";

interface Props {
  sessionRef: { readonly current: DerivSession | null };
  connected: boolean;
  symbols?: SymbolInfo[];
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

interface CachedSqueezeQuote {
  blueprint: SqueezeBlueprint;
  valuation: SqueezeValuation;
  fetchedAt: number;
}

interface LiveSqueezeLeg {
  spec: SqueezeLegSpec;
  contractId: number;
  watchId: string;
  buyPrice: number;
  payout: number;
  bidPrice: number;
  isValidToSell: boolean;
  isSold: boolean;
  sellInFlight: boolean;
  settledProfit: number;
  remainingTicks: number;
  remainingSeconds: number;
  ticksObserved: number;
}

interface ActiveSqueezeRound {
  roundId: number;
  symbol: string;
  blueprint: SqueezeBlueprint;
  valuation: SqueezeValuation;
  entrySpot: number;
  currentSpot: number;
  openedAt: number;
  newlyVaultedBeforeRound: number;
  legs: LiveSqueezeLeg[];
}

interface SqueezeScannerRow {
  symbol: string;
  label: string;
  samples: number;
  ready: boolean;
  spot: number | null;
  pipSize: number;
  telemetry: SqueezeTelemetry | null;
  blueprint: SqueezeBlueprint | null;
  valuation: SqueezeValuation | null;
  errorNote: string | null;
}

interface ParsedPoc {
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

function parsePoc(raw: unknown): ParsedPoc | null {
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

  const cid = Math.trunc(num(poc.contract_id));
  if (!Number.isFinite(cid) || cid <= 0) return null;

  const status = typeof poc.status === "string" ? poc.status.toLowerCase() : "open";
  const isSold = poc.is_sold === 1 || poc.is_sold === true || status !== "open";
  const isValidToSell = poc.is_valid_to_sell === 1 || poc.is_valid_to_sell === true;
  const ticksArr = Array.isArray(poc.tick_stream) ? poc.tick_stream : null;

  return {
    contractId: cid,
    buyPrice: Math.max(0, num(poc.buy_price, 0)),
    payout: Math.max(0, num(poc.payout, 0)),
    bidPrice: Math.max(0, num(poc.bid_price, 0)),
    sellPrice: Number.isFinite(num(poc.sell_price)) ? num(poc.sell_price) : null,
    profit: Number.isFinite(num(poc.profit)) ? num(poc.profit) : null,
    entrySpot: Number.isFinite(num(poc.entry_spot)) ? num(poc.entry_spot) : null,
    currentSpot: Number.isFinite(num(poc.current_spot)) ? num(poc.current_spot) : null,
    tickCount: Number.isFinite(num(poc.tick_count)) ? Math.trunc(num(poc.tick_count)) : null,
    tickStreamLen: ticksArr ? ticksArr.length : null,
    dateExpiry: Number.isFinite(num(poc.date_expiry)) ? num(poc.date_expiry) : null,
    currentSpotTime: Number.isFinite(num(poc.current_spot_time)) ? num(poc.current_spot_time) : null,
    isValidToSell,
    isSold,
  };
}

function mergeTicks(prev: readonly Tick[], next: readonly Tick[], cap = 130): Tick[] {
  const map = new Map<number, Tick>();
  for (const t of prev) {
    if (Number.isFinite(t.quote) && t.quote > 0) map.set(t.epoch, t);
  }
  for (const t of next) {
    if (Number.isFinite(t.quote) && t.quote > 0) map.set(t.epoch, t);
  }
  return [...map.values()].sort((a, b) => a.epoch - b.epoch).slice(-cap);
}

function parseMinBarrierHint(msg: string): number | null {
  const m = /(?:minimum|at least|greater than|barrier is)\s*[+-]?(\d+(?:\.\d+)?)/i.exec(msg);
  if (!m) return null;
  const v = Number(m[1]);
  return Number.isFinite(v) && v > 0 ? v : null;
}

function makeInitialLadder(maxSteps: 1 | 2 | 3 = SQUEEZE_DEFAULT_MAX_STEPS): VaultLadderState {
  return {
    currentStep: 1,
    maxSteps,
    streakProfitSoFar: 0,
    lockedVaultThisStreak: 0,
    totalVaultedProfit: 0,
  };
}

function makeInitialRows(): SqueezeScannerRow[] {
  return SQUEEZE_UNIVERSE.map((m) => ({
    symbol: m.symbol,
    label: m.label,
    samples: 0,
    ready: false,
    spot: null,
    pipSize: m.defaultPip,
    telemetry: null,
    blueprint: null,
    valuation: null,
    errorNote: null,
  }));
}

export default function SqueezeIgnitionPage({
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
  // 1. Hoisted refs (zero stale closures across live ticks & WebSocket frames)
  const aliveRef = useRef<boolean>(true);
  const connectedRef = useRef<boolean>(connected);
  const accountKindRef = useRef<string>(accountKind);
  const currencyRef = useRef<string>(currency || "USD");

  const armedRef = useRef<boolean>(false);
  const realOkRef = useRef<boolean>(false);
  const execBusyRef = useRef<boolean>(false);
  const cooldownUntilRef = useRef<number>(0);

  const weaponRef = useRef<SqueezeWeaponId>("gear_shift_ladder");
  const baseStakeRef = useRef<number>(SQUEEZE_BASE_STAKE);
  const maxStepsRef = useRef<1 | 2 | 3>(SQUEEZE_DEFAULT_MAX_STEPS);
  const vaultLockPctRef = useRef<number>(SQUEEZE_DEFAULT_VAULT_LOCK_PCT);
  const minScoreRef = useRef<number>(SQUEEZE_DEFAULT_MIN_SCORE);
  const oneToOneLockRef = useRef<boolean>(false);
  const stopLossUsdRef = useRef<number>(SQUEEZE_DEFAULT_SL_USD);
  const takeProfitUsdRef = useRef<number>(SQUEEZE_DEFAULT_TP_USD);

  const ladderRef = useRef<VaultLadderState>(makeInitialLadder());
  const historiesRef = useRef<Map<string, Tick[]>>(new Map());
  const telemetryRef = useRef<Map<string, SqueezeTelemetry>>(new Map());
  const capsRef = useRef<Map<string, SqueezeSymbolCaps>>(new Map());
  const capsLoadingRef = useRef<Set<string>>(new Set());
  const blueprintsRef = useRef<Map<string, SqueezeBlueprint>>(new Map());
  const quotesRef = useRef<Map<string, CachedSqueezeQuote>>(new Map());
  const minBarrierFloorRef = useRef<Map<string, number>>(new Map());
  const errorsRef = useRef<Map<string, string>>(new Map());
  const subIdsRef = useRef<Map<string, string>>(new Map());
  const streamGenRef = useRef<number>(0);
  const staggerTimersRef = useRef<number[]>([]);
  const quoteBusyRef = useRef<boolean>(false);
  const quoteCursorRef = useRef<number>(0);

  const activeRoundRef = useRef<ActiveSqueezeRound | null>(null);
  const finalizedRoundIdsRef = useRef<Set<number>>(new Set());
  const tradePnlsRef = useRef<number[]>([]);
  const roundCounterRef = useRef<number>(0);
  const auditCounterRef = useRef<number>(0);

  // 2. React State
  const [armed, setArmed] = useState<boolean>(false);
  const [realOk, setRealOk] = useState<boolean>(false);
  const [realModalOpen, setRealModalOpen] = useState<boolean>(false);
  const [realConfirmText, setRealConfirmText] = useState<string>("");

  const [weapon, setWeapon] = useState<SqueezeWeaponId>("gear_shift_ladder");
  const [baseStake, setBaseStake] = useState<number>(SQUEEZE_BASE_STAKE);
  const [maxSteps, setMaxSteps] = useState<1 | 2 | 3>(SQUEEZE_DEFAULT_MAX_STEPS);
  const [vaultLockPct, setVaultLockPct] = useState<number>(SQUEEZE_DEFAULT_VAULT_LOCK_PCT);
  const [minScore, setMinScore] = useState<number>(SQUEEZE_DEFAULT_MIN_SCORE);
  const [oneToOneLock, setOneToOneLock] = useState<boolean>(false);
  const [stopLossUsd, setStopLossUsd] = useState<number>(SQUEEZE_DEFAULT_SL_USD);
  const [takeProfitUsd, setTakeProfitUsd] = useState<number>(SQUEEZE_DEFAULT_TP_USD);

  const [ladder, setLadder] = useState<VaultLadderState>(() => makeInitialLadder());
  const [rows, setRows] = useState<SqueezeScannerRow[]>(() => makeInitialRows());
  const [focusedSymbol, setFocusedSymbol] = useState<string>("1HZ100V");
  const [activeRound, setActiveRound] = useState<ActiveSqueezeRound | null>(null);
  const [tradePnls, setTradePnls] = useState<number[]>([]);
  const [auditLogs, setAuditLogs] = useState<SqueezeAuditEntry[]>([]);
  const [statusBanner, setStatusBanner] = useState<string>(
    "Paused — streaming 10-market TTM Squeeze, SMC Liquidity Sweeps & Vault-Split Compounding Ladder.",
  );
  const [breakerNotice, setBreakerNotice] = useState<string | null>(null);
  const [showGuide, setShowGuide] = useState<boolean>(false);

  // Sync mirrors
  connectedRef.current = connected;
  accountKindRef.current = accountKind;
  currencyRef.current = currency || "USD";
  armedRef.current = armed;
  realOkRef.current = realOk;
  weaponRef.current = weapon;
  baseStakeRef.current = clampSq(baseStake, SQUEEZE_BASE_STAKE, SQUEEZE_MAX_BASE_STAKE);
  maxStepsRef.current = maxSteps;
  vaultLockPctRef.current = clampSq(vaultLockPct, 25, 75);
  minScoreRef.current = clampSq(minScore, 40, 90);
  oneToOneLockRef.current = oneToOneLock;
  stopLossUsdRef.current = Math.max(0.35, stopLossUsd);
  takeProfitUsdRef.current = Math.max(0.35, takeProfitUsd);

  const sessionSummary = useMemo(() => computeSqueezeSessionSummary(tradePnls), [tradePnls]);
  const nextStepAlloc = useMemo(
    () =>
      computeVaultLadderAllocation({
        ladder,
        baseStake,
        vaultLockPct,
      }),
    [baseStake, ladder, vaultLockPct],
  );

  const appendAudit = useCallback((entry: Omit<SqueezeAuditEntry, "id" | "timestampIso">) => {
    auditCounterRef.current += 1;
    const item: SqueezeAuditEntry = {
      ...entry,
      id: auditCounterRef.current,
      timestampIso: new Date().toISOString(),
    };
    setAuditLogs((prev) => [item, ...prev].slice(0, 250));
  }, []);

  const publishRows = useCallback(() => {
    const now = Date.now();
    const next: SqueezeScannerRow[] = SQUEEZE_UNIVERSE.map((m) => {
      const tel = telemetryRef.current.get(m.symbol) ?? null;
      const caps = capsRef.current.get(m.symbol);
      const bp = blueprintsRef.current.get(m.symbol) ?? null;
      const cached = quotesRef.current.get(m.symbol) ?? null;
      const fresh =
        cached !== null &&
        bp !== null &&
        now - cached.fetchedAt <= SQUEEZE_QUOTE_TTL_MS &&
        cached.blueprint.weapon === weaponRef.current &&
        cached.blueprint.step === ladderRef.current.currentStep;

      return {
        symbol: m.symbol,
        label: m.label,
        samples: tel?.samples ?? 0,
        ready: tel?.ready ?? false,
        spot: tel && tel.spot > 0 ? tel.spot : null,
        pipSize: caps?.pipSize ?? m.defaultPip,
        telemetry: tel,
        blueprint: fresh ? cached.blueprint : bp,
        valuation: fresh ? cached.valuation : null,
        errorNote: errorsRef.current.get(m.symbol) ?? null,
      };
    });
    setRows(next);
  }, []);

  const recomputeSymbol = useCallback((symbol: string) => {
    const hist = historiesRef.current.get(symbol) ?? [];
    const caps = capsRef.current.get(symbol) ?? defaultSqueezeCapabilities(symbol);
    const tel = analyzeSqueezeConfluence(hist, symbol, caps.pipSize);
    telemetryRef.current.set(symbol, tel);
    if (!tel.ready) {
      blueprintsRef.current.delete(symbol);
      return;
    }

    const bp = buildSqueezeBlueprint({
      telemetry: tel,
      caps,
      weapon: weaponRef.current,
      ladder: ladderRef.current,
      baseStake: baseStakeRef.current,
      vaultLockPct: vaultLockPctRef.current,
      minBarrierFloor: minBarrierFloorRef.current.get(symbol),
    });

    if (bp) {
      blueprintsRef.current.set(symbol, bp);
    } else {
      blueprintsRef.current.delete(symbol);
    }
  }, []);

  useEffect(() => {
    ladderRef.current = { ...ladderRef.current, maxSteps };
    setLadder((prev) => ({ ...prev, maxSteps }));
    for (const s of SQUEEZE_SYMBOLS) {
      recomputeSymbol(s);
      quotesRef.current.delete(s);
    }
    publishRows();
  }, [baseStake, maxSteps, minScore, publishRows, recomputeSymbol, vaultLockPct, weapon]);

  // Quote blueprint with self-healing barrier floor hygiene on ONETOUCH
  const priceBlueprint = useCallback(
    async (baseBp: SqueezeBlueprint): Promise<CachedSqueezeQuote | null> => {
      const session = sessionRef.current;
      if (!session || !connectedRef.current) return null;

      const sendQuotes = async (bp: SqueezeBlueprint): Promise<CachedSqueezeQuote | null> => {
        const reqs: QuoteRequest[] = bp.legs.map((leg) => ({
          symbol: bp.symbol,
          contract: leg.contractType,
          barrier: leg.barrier,
          duration: leg.duration,
          durationUnit: leg.durationUnit,
          stake: leg.stake,
          currency: currencyRef.current,
        }));
        const quotes: Quote[] =
          reqs.length === 1 ? [await session.quote(reqs[0])] : await session.quoteBundle(reqs);
        const valuation = evaluateSqueezeQuotes({
          blueprint: bp,
          quotes,
          minScore: minScoreRef.current,
        });
        if (!valuation) return null;
        return {
          blueprint: bp,
          valuation,
          fetchedAt: Date.now(),
        };
      };

      try {
        const res = await sendQuotes(baseBp);
        errorsRef.current.delete(baseBp.symbol);
        return res;
      } catch (err) {
        if (isRateLimit(err)) return null;
        const msg = err instanceof Error ? err.message : String(err);
        const hint = parseMinBarrierHint(msg);
        const otLeg = baseBp.legs.find((l) => l.contractType === "ONETOUCH");
        if (otLeg && /barrier/i.test(msg)) {
          const raised =
            hint !== null
              ? Math.max(hint + baseBp.pipSize * 2, otLeg.barrierOffset * 1.12)
              : otLeg.barrierOffset * 1.28;
          minBarrierFloorRef.current.set(baseBp.symbol, raised);
          const clean = sanitizeSqueezeBarrier(raised, baseBp.pipSize, baseBp.direction, 20, raised);
          const adjustedBp: SqueezeBlueprint = {
            ...baseBp,
            targetBarrierPrice:
              baseBp.direction === "BULL" ? baseBp.spot + clean.offset : baseBp.spot - clean.offset,
            legs: baseBp.legs.map((l) =>
              l.contractType === "ONETOUCH"
                ? { ...l, barrier: clean.barrier, barrierOffset: clean.offset }
                : l,
            ),
          };
          try {
            const retried = await sendQuotes(adjustedBp);
            errorsRef.current.delete(baseBp.symbol);
            return retried;
          } catch (retryErr) {
            const rMsg = retryErr instanceof Error ? retryErr.message : String(retryErr);
            errorsRef.current.set(baseBp.symbol, rMsg.slice(0, 64));
            return null;
          }
        }
        errorsRef.current.set(baseBp.symbol, msg.slice(0, 64));
        return null;
      }
    },
    [sessionRef],
  );

  // Execute Round (Auto or Manual Fire)
  const executeSqueezeRound = useCallback(
    async (symbol: string, origin: "auto" | "manual", snapshotBp?: SqueezeBlueprint) => {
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

      if (!snapshotBp) recomputeSymbol(symbol);
      const bp = snapshotBp ?? blueprintsRef.current.get(symbol);
      if (!bp) return;

      execBusyRef.current = true;
      try {
        const cached = quotesRef.current.get(symbol);
        const fresh =
          cached &&
          Date.now() - cached.fetchedAt <= 3500 &&
          cached.blueprint.weapon === bp.weapon &&
          cached.blueprint.step === bp.step &&
          cached.blueprint.direction === bp.direction &&
          (origin === "manual" || cached.valuation.qualifies)
            ? cached
            : await priceBlueprint(bp);

        if (!fresh) return;
        quotesRef.current.set(symbol, fresh);

        if (origin === "auto" && !fresh.valuation.qualifies) {
          publishRows();
          return;
        }

        let pack = fresh;
        let buyOutcomes = await Promise.allSettled(
          pack.valuation.quotes.map((q) => session.buy(q.id, q.ask)),
        );
        if (buyOutcomes.every((o) => o.status === "rejected")) {
          const requoted = await priceBlueprint(bp);
          if (requoted && (origin === "manual" || requoted.valuation.qualifies)) {
            pack = requoted;
            quotesRef.current.set(symbol, requoted);
            buyOutcomes = await Promise.allSettled(
              requoted.valuation.quotes.map((q) => session.buy(q.id, q.ask)),
            );
          }
        }

        const liveLegs: LiveSqueezeLeg[] = [];
        for (let i = 0; i < buyOutcomes.length; i += 1) {
          const outcome = buyOutcomes[i];
          if (outcome.status === "fulfilled" && outcome.value > 0) {
            const cid = outcome.value;
            const q = pack.valuation.quotes[i];
            const spec = pack.blueprint.legs[i];
            let watchId = "";
            try {
              watchId = await session.watch(cid);
            } catch {
              watchId = "";
            }
            liveLegs.push({
              spec,
              contractId: cid,
              watchId,
              buyPrice: q.ask,
              payout: q.payout,
              bidPrice: q.ask,
              isValidToSell: false,
              isSold: false,
              sellInFlight: false,
              settledProfit: 0,
              remainingTicks: spec.durationUnit === "t" ? spec.duration : 99,
              remainingSeconds: spec.duration,
              ticksObserved: 0,
            });
          }
        }

        if (liveLegs.length === 0) {
          const firstRej = buyOutcomes.find((o) => o.status === "rejected") as PromiseRejectedResult | undefined;
          const errMsg = firstRej?.reason instanceof Error ? firstRej.reason.message : "Purchase rejected.";
          errorsRef.current.set(symbol, errMsg.slice(0, 64));
          if (origin === "manual") onNotice(errMsg, "bad");
          return;
        }

        roundCounterRef.current += 1;
        const round: ActiveSqueezeRound = {
          roundId: roundCounterRef.current,
          symbol,
          blueprint: pack.blueprint,
          valuation: pack.valuation,
          entrySpot: pack.blueprint.spot,
          currentSpot: pack.blueprint.spot,
          openedAt: Date.now(),
          newlyVaultedBeforeRound: pack.blueprint.newlyVaultedUsd,
          legs: liveLegs,
        };

        activeRoundRef.current = round;
        setActiveRound(round);
        setFocusedSymbol(symbol);

        appendAudit({
          event: "FIRE",
          symbol,
          weaponCode: pack.blueprint.weaponCode,
          signalKind: pack.blueprint.signalKind,
          score: pack.blueprint.confluenceScore,
          stake: round2(liveLegs.reduce((s, l) => s + l.buyPrice, 0)),
          netPnl: 0,
          summary: `${origin.toUpperCase()} ${pack.blueprint.direction} — ${pack.blueprint.rationale}`,
        });

        setStatusBanner(
          `Fired ${pack.blueprint.weaponCode} (${pack.blueprint.direction}) on ${symbol} — max payout +$${pack.valuation.maxNetProfit.toFixed(2)}!`,
        );
      } finally {
        execBusyRef.current = false;
        publishRows();
      }
    },
    [appendAudit, onConnect, onNotice, priceBlueprint, publishRows, recomputeSymbol, sessionRef],
  );

  // Live proposal_open_contract Settlement & Optional 1:1 Lock Handler
  const handleContractFrame = useCallback(
    (rawPayload: unknown) => {
      const frame = parsePoc(rawPayload);
      if (!frame) return;
      const round = activeRoundRef.current;
      if (!round) return;

      const idx = round.legs.findIndex((l) => l.contractId === frame.contractId);
      if (idx < 0) return;

      const session = sessionRef.current;
      const leg = round.legs[idx];
      const buyPrice = frame.buyPrice > 0 ? frame.buyPrice : leg.buyPrice;
      const payout = frame.payout > 0 ? frame.payout : leg.payout;
      const bidPrice = frame.bidPrice >= 0 ? frame.bidPrice : leg.bidPrice;
      const entrySpot = frame.entrySpot ?? round.entrySpot;
      const currentSpot =
        frame.currentSpot ?? telemetryRef.current.get(round.symbol)?.spot ?? round.currentSpot;

      let remainingTicks = leg.remainingTicks;
      if (leg.spec.durationUnit === "t") {
        const total = frame.tickCount ?? leg.spec.duration;
        const seen = frame.tickStreamLen !== null ? frame.tickStreamLen : leg.ticksObserved;
        remainingTicks = Math.max(0, total - seen);
      }

      let remainingSeconds = leg.remainingSeconds;
      if (frame.dateExpiry !== null) {
        const nowSec = frame.currentSpotTime ?? Math.floor(Date.now() / 1000);
        remainingSeconds = Math.max(0, frame.dateExpiry - nowSec);
      } else if (leg.spec.durationUnit === "s") {
        remainingSeconds = Math.max(0, leg.spec.duration - (Date.now() - round.openedAt) / 1000);
      }

      let settledProfit = leg.settledProfit;
      if (frame.isSold) {
        const cash = frame.sellPrice !== null ? frame.sellPrice : bidPrice;
        settledProfit = frame.profit !== null ? round2(frame.profit) : round2(cash - buyPrice);
        if (leg.watchId && session) {
          void session.forget(leg.watchId).catch(() => undefined);
        }
      }

      const updatedLeg: LiveSqueezeLeg = {
        ...leg,
        buyPrice,
        payout,
        bidPrice,
        isValidToSell: frame.isValidToSell,
        isSold: frame.isSold,
        settledProfit,
        remainingTicks,
        remainingSeconds,
      };

      const nextLegs = round.legs.map((l, i) => (i === idx ? updatedLeg : l));
      const nextRound: ActiveSqueezeRound = {
        ...round,
        entrySpot,
        currentSpot,
        legs: nextLegs,
      };

      // All legs settled -> advance Vault-Split Compounding Ladder!
      if (nextLegs.every((l) => l.isSold)) {
        if (finalizedRoundIdsRef.current.has(round.roundId)) return;
        finalizedRoundIdsRef.current.add(round.roundId);
        activeRoundRef.current = null;
        setActiveRound(null);

        const roundNet = round2(nextLegs.reduce((s, l) => s + l.settledProfit, 0));
        const totalCost = round2(nextLegs.reduce((s, l) => s + l.buyPrice, 0));

        tradePnlsRef.current = [...tradePnlsRef.current, roundNet];
        setTradePnls(tradePnlsRef.current.slice());

        const ladderOutcome = advanceVaultLadderOnSettlement({
          prev: ladderRef.current,
          roundNetProfit: roundNet,
          newlyVaultedBeforeRound: round.newlyVaultedBeforeRound,
        });
        ladderRef.current = ladderOutcome.next;
        setLadder(ladderOutcome.next);
        cooldownUntilRef.current = Date.now() + SQUEEZE_COOLDOWN_MS;

        appendAudit({
          event: "SETTLED",
          symbol: round.symbol,
          weaponCode: round.blueprint.weaponCode,
          signalKind: round.blueprint.signalKind,
          score: round.blueprint.confluenceScore,
          stake: totalCost,
          netPnl: roundNet,
          summary: `${round.blueprint.weaponCode} settled ${roundNet >= 0 ? "+" : ""}$${roundNet.toFixed(2)} -> Next: Step ${ladderOutcome.next.currentStep}/${ladderOutcome.next.maxSteps} (Vault +$${ladderOutcome.next.totalVaultedProfit.toFixed(2)})`,
        });

        for (const s of SQUEEZE_SYMBOLS) {
          recomputeSymbol(s);
          quotesRef.current.delete(s);
        }
        publishRows();

        const summaryAfter = computeSqueezeSessionSummary(tradePnlsRef.current);
        if (summaryAfter.netPnl <= -Math.abs(stopLossUsdRef.current)) {
          const msg = `Session Stop-Loss reached (${summaryAfter.netPnl.toFixed(2)} ${currencyRef.current}). Auto-exec disarmed.`;
          armedRef.current = false;
          setArmed(false);
          setBreakerNotice(msg);
          setStatusBanner("Paused — Session Stop-Loss circuit breaker tripped.");
          appendAudit({
            event: "BREAKER",
            symbol: "ALL",
            weaponCode: "SL",
            signalKind: "BREAKER",
            score: 0,
            stake: 0,
            netPnl: summaryAfter.netPnl,
            summary: msg,
          });
          return;
        }

        if (summaryAfter.netPnl >= Math.abs(takeProfitUsdRef.current)) {
          const msg = `Session Take-Profit locked (+${summaryAfter.netPnl.toFixed(2)} ${currencyRef.current} >= +${takeProfitUsdRef.current.toFixed(2)})!`;
          armedRef.current = false;
          setArmed(false);
          setBreakerNotice(msg);
          setStatusBanner("Paused — Session Take-Profit target achieved!");
          appendAudit({
            event: "BREAKER",
            symbol: "ALL",
            weaponCode: "TP",
            signalKind: "BREAKER",
            score: 0,
            stake: 0,
            netPnl: summaryAfter.netPnl,
            summary: msg,
          });
          return;
        }

        setStatusBanner(
          roundNet >= 0
            ? `WON +$${roundNet.toFixed(2)}! Ladder now at Step ${ladderOutcome.next.currentStep}/${ladderOutcome.next.maxSteps} · Vault +$${ladderOutcome.next.totalVaultedProfit.toFixed(2)}.`
            : `Settled $${roundNet.toFixed(2)} — zero Martingale reset to Step 1 ($${baseStakeRef.current.toFixed(2)}).`,
        );
        return;
      }

      // Exit-Only 1:1 Profit Lock on resellable legs (e.g. 15s intraday)
      if (
        oneToOneLockRef.current &&
        !updatedLeg.isSold &&
        !updatedLeg.sellInFlight &&
        updatedLeg.isValidToSell &&
        session
      ) {
        const guardOk =
          updatedLeg.spec.durationUnit === "t"
            ? updatedLeg.remainingTicks > 1
            : updatedLeg.remainingSeconds > 2;
        const target = round2(baseStakeRef.current);
        const maxLegNet = round2(Math.max(0, payout - buyPrice));
        const liveLegNet = round2(bidPrice - buyPrice);
        const hitTarget =
          liveLegNet >= target - 1e-6 ||
          (maxLegNet > 0.05 && maxLegNet < target && liveLegNet >= round2(0.8 * maxLegNet) - 1e-6);

        if (guardOk && hitTarget) {
          updatedLeg.sellInFlight = true;
          nextRound.legs[idx] = updatedLeg;
          activeRoundRef.current = nextRound;
          setActiveRound(nextRound);
          void session.sell(updatedLeg.contractId, 0).catch(() => undefined);
          return;
        }
      }

      activeRoundRef.current = nextRound;
      setActiveRound(nextRound);
    },
    [appendAudit, publishRows, recomputeSymbol, sessionRef],
  );

  useEffect(() => {
    bindContractListener(handleContractFrame);
    return () => bindContractListener(null);
  }, [bindContractListener, handleContractFrame]);

  useEffect(() => {
    if (!bindNavigationGuard) return;
    bindNavigationGuard(() =>
      activeRoundRef.current
        ? "Squeeze Vault has a live fast trade settling — wait a few seconds before navigating away."
        : null,
    );
    return () => bindNavigationGuard(null);
  }, [bindNavigationGuard]);

  // Bank Active Streak Immediately Into Vault (Manual Profit Lock Button)
  const handleBankStreakNow = useCallback(() => {
    const cur = ladderRef.current;
    if (cur.streakProfitSoFar <= 0) return;
    const unvaulted = round2(Math.max(0, cur.streakProfitSoFar - cur.lockedVaultThisStreak));
    const next: VaultLadderState = {
      currentStep: 1,
      maxSteps: cur.maxSteps,
      streakProfitSoFar: 0,
      lockedVaultThisStreak: 0,
      totalVaultedProfit: round2(cur.totalVaultedProfit + unvaulted),
    };
    ladderRef.current = next;
    setLadder(next);
    for (const s of SQUEEZE_SYMBOLS) {
      recomputeSymbol(s);
      quotesRef.current.delete(s);
    }
    publishRows();
    appendAudit({
      event: "VAULT_LOCK",
      symbol: "VAULT",
      weaponCode: `S${cur.currentStep}->S1`,
      signalKind: "MANUAL_VAULT",
      score: 100,
      stake: 0,
      netPnl: cur.streakProfitSoFar,
      summary: `Manually banked +$${cur.streakProfitSoFar.toFixed(2)} streak into Session Vault (Total Vault +$${next.totalVaultedProfit.toFixed(2)}).`,
    });
    setStatusBanner(
      `Banked +$${cur.streakProfitSoFar.toFixed(2)} streak into Vault! Reset cleanly to Step 1 ($${baseStakeRef.current.toFixed(2)}).`,
    );
  }, [appendAudit, publishRows, recomputeSymbol]);

  const handleFlattenAll = useCallback(() => {
    armedRef.current = false;
    setArmed(false);
    const session = sessionRef.current;
    const round = activeRoundRef.current;
    let sold = 0;
    if (round && session) {
      for (const l of round.legs) {
        const ok =
          l.isValidToSell &&
          !l.isSold &&
          !l.sellInFlight &&
          (l.spec.durationUnit === "t" ? l.remainingTicks > 1 : l.remainingSeconds > 2);
        if (ok) {
          sold += 1;
          void session.sell(l.contractId, 0).catch(() => undefined);
        }
      }
    }
    setStatusBanner(
      sold > 0
        ? `FLATTEN ALL: Disarmed & sold ${sold} resellable leg(s).`
        : "FLATTEN ALL: Auto-execution disarmed immediately.",
    );
    appendAudit({
      event: "FLATTEN",
      symbol: round?.symbol ?? "ALL",
      weaponCode: "EMERGENCY",
      signalKind: "FLATTEN",
      score: 0,
      stake: 0,
      netPnl: 0,
      summary: `FLATTEN ALL triggered (${sold} leg(s) sold).`,
    });
  }, [appendAudit, sessionRef]);

  // 10-Market Staggered Seed & Live Tick Stream
  useEffect(() => {
    const session = sessionRef.current;
    if (!connected || !session) {
      if (armedRef.current) {
        armedRef.current = false;
        setArmed(false);
      }
      return;
    }

    const gen = ++streamGenRef.current;
    const prevTickAny = session.onTickAny;

    session.onTickAny = (sym: string, tick: Tick) => {
      prevTickAny?.(sym, tick);
      if (!SQUEEZE_SYMBOLS.includes(sym)) return;

      const prev = historiesRef.current.get(sym) ?? [];
      historiesRef.current.set(sym, [...prev.slice(-129), tick]);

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

      recomputeSymbol(sym);
      publishRows();
    };

    const initSymbol = async (sym: string) => {
      if (!aliveRef.current || gen !== streamGenRef.current) return;

      if (!capsRef.current.has(sym) && !capsLoadingRef.current.has(sym)) {
        capsLoadingRef.current.add(sym);
        session
          .contractsFor(sym)
          .then((offers: ContractOffer[]) => {
            if (!aliveRef.current || gen !== streamGenRef.current) return;
            capsRef.current.set(sym, extractSqueezeCapabilities(sym, offers));
            recomputeSymbol(sym);
            publishRows();
          })
          .catch(() => undefined)
          .finally(() => {
            capsLoadingRef.current.delete(sym);
          });
      }

      try {
        const hist = await session.history(sym, SQUEEZE_SEED_TICKS, "ticks");
        if (!aliveRef.current || gen !== streamGenRef.current) return;
        historiesRef.current.set(sym, mergeTicks(historiesRef.current.get(sym) ?? [], hist));
        recomputeSymbol(sym);
        publishRows();
      } catch {
        // Warms from live stream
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
          errorsRef.current.set(sym, (err instanceof Error ? err.message : String(err)).slice(0, 60));
        }
      }
    };

    SQUEEZE_INTERLEAVED_SYMBOLS.forEach((sym, idx) => {
      if (idx === 0) {
        void initSymbol(sym);
      } else {
        const tid = window.setTimeout(() => {
          staggerTimersRef.current = staggerTimersRef.current.filter((x) => x !== tid);
          void initSymbol(sym);
        }, idx * SQUEEZE_STAGGER_MS);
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
  }, [accountId, connected, publishRows, recomputeSymbol, sessionRef]);

  // Direct Live-Signal Atomic Auto-Exec Dispatcher & Background Quote Preview Loop
  useEffect(() => {
    if (!connected) return;

    const timer = window.setInterval(async () => {
      if (!connectedRef.current || quoteBusyRef.current || execBusyRef.current) return;
      if (activeRoundRef.current !== null) return;

      const warmCandidates = SQUEEZE_INTERLEAVED_SYMBOLS.filter((s) => blueprintsRef.current.has(s));
      if (warmCandidates.length === 0) return;

      // 1. Direct Atomic Auto-Execution: inspect ALL 10 live blueprints in memory first!
      if (armedRef.current && Date.now() >= cooldownUntilRef.current) {
        let bestLiveBp: SqueezeBlueprint | null = null;
        let highestAnyBp: SqueezeBlueprint | null = null;
        for (const s of warmCandidates) {
          const liveBp = blueprintsRef.current.get(s);
          if (!liveBp) continue;
          if (!highestAnyBp || liveBp.confluenceScore > highestAnyBp.confluenceScore) {
            highestAnyBp = liveBp;
          }
          if (liveBp.signalKind === "SCANNING" || liveBp.confluenceScore < minScoreRef.current) continue;
          if (!bestLiveBp || liveBp.confluenceScore > bestLiveBp.confluenceScore) {
            bestLiveBp = liveBp;
          }
        }

        if (bestLiveBp) {
          await executeSqueezeRound(bestLiveBp.symbol, "auto", bestLiveBp);
          return;
        }

        if (highestAnyBp && activeRoundRef.current === null) {
          setStatusBanner(
            `AUTO-EXEC: ARMED (${warmCandidates.length}/10 ready) — top live score ${highestAnyBp.confluenceScore}/100 on ${highestAnyBp.symbol}; awaiting >= ${minScoreRef.current}/100 signal…`,
          );
        }
      }

      // 2. Round-robin quote preview for scanner table UI
      const idx = quoteCursorRef.current % warmCandidates.length;
      quoteCursorRef.current += 1;
      const targetSym = warmCandidates[idx];
      const bp = blueprintsRef.current.get(targetSym);
      if (!bp) return;

      quoteBusyRef.current = true;
      try {
        const quoted = await priceBlueprint(bp);
        if (quoted) {
          quotesRef.current.set(targetSym, quoted);
          publishRows();
        }
      } finally {
        quoteBusyRef.current = false;
      }
    }, SQUEEZE_QUOTE_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [connected, executeSqueezeRound, priceBlueprint, publishRows]);

  useEffect(() => {
    setRealOk(false);
    if (armedRef.current) {
      armedRef.current = false;
      setArmed(false);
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
      setStatusBanner("AUTO-EXEC: PAUSED — 10-market Squeeze & SMC scanner remains live.");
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
    cooldownUntilRef.current = 0;
    armedRef.current = true;
    setArmed(true);
    setStatusBanner(
      `AUTO-EXEC: ARMED — sniping Squeeze Ignitions & SMC Liquidity Sweeps >= ${minScore}/100 across 10 markets.`,
    );

    // Immediate kick if any market already has an active signal >= minScore right now!
    if (activeRoundRef.current === null && !execBusyRef.current) {
      let bestLiveBp: SqueezeBlueprint | null = null;
      for (const s of SQUEEZE_INTERLEAVED_SYMBOLS) {
        const liveBp = blueprintsRef.current.get(s);
        if (!liveBp || liveBp.signalKind === "SCANNING" || liveBp.confluenceScore < minScoreRef.current) continue;
        if (!bestLiveBp || liveBp.confluenceScore > bestLiveBp.confluenceScore) {
          bestLiveBp = liveBp;
        }
      }
      if (bestLiveBp) {
        void executeSqueezeRound(bestLiveBp.symbol, "auto", bestLiveBp);
      }
    }
  }, [accountKind, armed, connected, executeSqueezeRound, minScore, onConnect, realOk]);

  const handleResetSession = useCallback(() => {
    armedRef.current = false;
    setArmed(false);
    tradePnlsRef.current = [];
    setTradePnls([]);
    const freshLadder = makeInitialLadder(maxStepsRef.current);
    ladderRef.current = freshLadder;
    setLadder(freshLadder);
    setAuditLogs([]);
    setBreakerNotice(null);
    for (const s of SQUEEZE_SYMBOLS) {
      recomputeSymbol(s);
      quotesRef.current.delete(s);
    }
    publishRows();
    setStatusBanner("Session & Vault Ladder reset to Step 1 ($0.35 base seed).");
  }, [publishRows, recomputeSymbol]);

  const handleExportCsv = useCallback(() => {
    if (typeof window === "undefined" || auditLogs.length === 0) return;
    const csv = buildSqueezeAuditCsv(auditLogs);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `squeeze-vault-audit-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }, [auditLogs]);

  const warmCount = useMemo(() => rows.filter((r) => r.ready).length, [rows]);
  const firingCount = useMemo(
    () => rows.filter((r) => r.telemetry && r.telemetry.signalKind !== "SCANNING" && r.telemetry.confluenceScore >= minScore).length,
    [minScore, rows],
  );

  const focusedRow = useMemo(() => {
    const sym = activeRound?.symbol ?? focusedSymbol;
    return rows.find((r) => r.symbol === sym) ?? rows[0];
  }, [activeRound?.symbol, focusedSymbol, rows]);

  const focusedQuotes = useMemo(() => {
    const sym = focusedRow?.symbol ?? "1HZ100V";
    return (historiesRef.current.get(sym) ?? []).map((t) => t.quote);
  }, [focusedRow]);

  return (
    <section className="w-full max-w-[100vw] overflow-x-hidden px-3 py-3 sm:px-5">
      <div className="mx-auto max-w-5xl space-y-3.5">
        {!connected ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-400/40 bg-cyan-500/10 px-3.5 py-2.5 text-xs text-cyan-200">
            <span>Connect your Deriv session to stream 10-market TTM Squeeze &amp; SMC Liquidity Sweeps.</span>
            <button
              type="button"
              onClick={onConnect}
              className="rounded-lg bg-cyan-400 px-3 py-1.5 font-semibold text-slate-950"
            >
              Connect Deriv
            </button>
          </div>
        ) : null}

        {/* Hero & Master Command Deck */}
        <article className="rounded-2xl border border-slate-800 bg-gradient-to-br from-slate-900 via-slate-900/95 to-cyan-950/30 p-3.5 shadow-xl">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider">
                <span className="rounded border border-cyan-400/40 bg-cyan-500/15 px-2 py-0.5 text-cyan-300">
                  Page 05 · Small-Account Accelerator
                </span>
                <span className="rounded border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-emerald-300">
                  TTM Squeeze × SMC Sweep + Vault Ladder
                </span>
              </div>
              <h2 className="mt-1.5 text-base font-bold tracking-tight text-slate-100 sm:text-lg">
                THE SMC × SQUEEZE VAULT ENGINE
              </h2>
              <p className="mt-0.5 max-w-2xl text-[11px] leading-relaxed text-slate-300">
                Fuses Bollinger-Keltner Volatility Squeezes &amp; Smart-Money Liquidity Sweeps with a 3-Step Gear-Shift Vault Ladder—turning a fixed $0.35 Step-1 entry into risk-free 8t ONETOUCH house-money rockets (zero Martingale).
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
                {warmCount}/10 warm · {firingCount} active signal(s) &ge; {minScore}
              </span>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-800/80 pt-3">
            <button
              type="button"
              onClick={handleToggleArmed}
              className={
                "rounded-xl px-3.5 py-2 text-xs font-bold tracking-wide transition " +
                (armed
                  ? "bg-cyan-400 text-slate-950 shadow-[0_0_18px_rgba(34,211,238,0.35)]"
                  : "border border-cyan-400/50 bg-cyan-500/15 text-cyan-200 hover:bg-cyan-500/25")
              }
            >
              {armed ? "AUTO-EXEC: ARMED" : "AUTO-EXEC: PAUSED"}
            </button>

            {ladder.streakProfitSoFar > 0 ? (
              <button
                type="button"
                onClick={handleBankStreakNow}
                className="rounded-xl bg-emerald-500 px-3 py-2 text-xs font-bold text-slate-950 shadow hover:bg-emerald-400"
              >
                {`BANK STREAK (+$${ladder.streakProfitSoFar.toFixed(2)})`}
              </button>
            ) : null}

            <button
              type="button"
              onClick={() => setOneToOneLock((v) => !v)}
              aria-pressed={oneToOneLock}
              className={
                "rounded-xl px-3 py-2 text-xs font-bold tracking-wide transition " +
                (oneToOneLock
                  ? "bg-emerald-400 text-slate-950"
                  : "border border-emerald-500/40 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20")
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
              onClick={() => setShowGuide((v) => !v)}
              className="rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-2 text-[11px] text-slate-300 hover:border-slate-500"
            >
              {showGuide ? "Hide Strategy Guide" : "How Vault-Split Works"}
            </button>
          </div>

          <div role="status" className="mt-2 text-[11px] text-slate-300">
            {statusBanner}
          </div>

          {breakerNotice ? (
            <div className="mt-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              {breakerNotice}
            </div>
          ) : null}

          {showGuide ? (
            <div className="mt-3 grid gap-2 rounded-xl border border-slate-800 bg-slate-950/90 p-3 text-[11px] leading-relaxed text-slate-300 sm:grid-cols-2">
              {(Object.keys(SQUEEZE_WEAPON_META) as SqueezeWeaponId[]).map((wid) => {
                const info = SQUEEZE_WEAPON_META[wid];
                return (
                  <div key={wid} className="rounded-lg border border-slate-800/80 bg-slate-900/60 p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-cyan-300">
                        {info.code} · {info.name}
                      </span>
                      <span className="text-[9.5px] text-emerald-300">{info.badge}</span>
                    </div>
                    <p className="mt-1 text-slate-400">{info.description}</p>
                  </div>
                );
              })}
            </div>
          ) : null}
        </article>

        {/* 3-Step Gear-Shift House-Money Vault Ladder Bar */}
        <article className="rounded-2xl border border-slate-800 bg-slate-900/85 p-3.5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
              Small-Account Vault-Split Compounding Ladder (Zero Martingale)
            </h3>
            <span className="font-mono text-xs font-bold text-emerald-300">
              Vault Banked: +${ladder.totalVaultedProfit.toFixed(2)} · Active Streak: +${ladder.streakProfitSoFar.toFixed(2)}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-2 text-[11px]">
            {[1, 2, 3].map((stepNum) => {
              const active = ladder.currentStep === stepNum;
              const disabledStep = stepNum > ladder.maxSteps;
              const stepTitle =
                stepNum === 1
                  ? "Step 1 · Seed Door"
                  : stepNum === 2
                    ? "Step 2 · Freeroll Rocket"
                    : "Step 3 · Vault Finale";
              const stepSub =
                stepNum === 1
                  ? `$${baseStake.toFixed(2)} Principal (5t Fast)`
                  : stepNum === 2
                    ? "94%–100% House Money (8t)"
                    : `Locks ${vaultLockPct}% in Vault First!`;

              return (
                <div
                  key={stepNum}
                  className={
                    "rounded-xl border p-2.5 transition " +
                    (disabledStep
                      ? "border-slate-800/50 bg-slate-950/40 opacity-45"
                      : active
                        ? "border-cyan-400/60 bg-cyan-500/15 shadow-[0_0_15px_rgba(34,211,238,0.15)]"
                        : stepNum < ladder.currentStep
                          ? "border-emerald-500/40 bg-emerald-500/10"
                          : "border-slate-800 bg-slate-950/80")
                  }
                >
                  <div className="font-bold text-slate-100">{stepTitle}</div>
                  <div className="mt-0.5 text-[10px] text-slate-400">{stepSub}</div>
                  {active && !disabledStep ? (
                    <div className="mt-1 font-mono text-[10px] font-semibold text-cyan-300">
                      Next Stake: ${nextStepAlloc.stake.toFixed(2)} (Floor{" "}
                      {nextStepAlloc.guaranteedFloorIfLostUsd >= 0 ? "+" : ""}$
                      {nextStepAlloc.guaranteedFloorIfLostUsd.toFixed(2)})
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </article>

        {/* Centerpiece 60fps Dual-Pane Visualizer */}
        <article className="rounded-2xl border border-slate-800 bg-slate-900/85 p-3.5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-1">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
              60fps TTM Squeeze, SMC FVG &amp; Momentum Histogram · {focusedRow?.symbol}
            </h3>
            <span className="text-[10px] text-slate-400">
              Tap any market row below to inspect its live Bollinger-Keltner coil &amp; SMC zones
            </span>
          </div>

          <SqueezeIgnitionCanvas
            telemetry={focusedRow?.telemetry ?? null}
            recentQuotes={focusedQuotes}
            activeEntrySpot={activeRound ? activeRound.entrySpot : null}
            activeTargetBarrier={
              activeRound
                ? activeRound.blueprint.targetBarrierPrice
                : focusedRow?.blueprint?.targetBarrierPrice ?? null
            }
            activeStep={ladder.currentStep}
            vaultedUsd={ladder.totalVaultedProfit}
          />
        </article>

        {/* Session Ledger & Live Ticket */}
        <article className="rounded-2xl border border-slate-800 bg-slate-900/85 p-3.5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
              Live Session Ledger &amp; Active Execution
            </h3>
            <button
              type="button"
              onClick={handleResetSession}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-[10px] text-slate-300 hover:border-slate-500"
            >
              Reset Session &amp; Vault
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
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
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2.5">
              <div className="text-[10px] text-slate-400">Wins / Losses</div>
              <div className="mt-0.5 font-mono text-sm font-semibold text-slate-100">
                {sessionSummary.wins}W / {sessionSummary.losses}L ({sessionSummary.winRatePct}%)
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2.5">
              <div className="text-[10px] text-slate-400">Profit Factor</div>
              <div className="mt-0.5 font-mono text-sm font-semibold text-emerald-300">
                {sessionSummary.profitFactor !== null ? `${sessionSummary.profitFactor.toFixed(2)}×` : "—"}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2.5">
              <div className="text-[10px] text-slate-400">Max Drawdown</div>
              <div className="mt-0.5 font-mono text-sm font-semibold text-rose-300">
                -${sessionSummary.maxDrawdown.toFixed(2)}
              </div>
            </div>
          </div>

          {activeRound ? (
            <div className="mt-2.5 space-y-1.5 rounded-xl border border-cyan-400/40 bg-cyan-500/10 p-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 font-semibold text-slate-100">
                <span>
                  Live Round #{activeRound.roundId} · {activeRound.blueprint.weaponCode} ({activeRound.blueprint.direction}) on {activeRound.symbol}
                </span>
                <span className="font-mono text-emerald-300">
                  Spot {activeRound.currentSpot.toFixed(decimalsForPip(activeRound.blueprint.pipSize))}
                </span>
              </div>
              {activeRound.legs.map((leg) => {
                const net = leg.isSold ? leg.settledProfit : round2(leg.bidPrice - leg.buyPrice);
                return (
                  <div
                    key={leg.contractId}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/90 px-2.5 py-1.5 text-[11px]"
                  >
                    <span className="font-semibold text-slate-200">
                      #{leg.contractId} · {leg.spec.label} (
                      {leg.isSold
                        ? "SETTLED"
                        : leg.spec.durationUnit === "t"
                          ? `${leg.remainingTicks}t left`
                          : `${Math.ceil(leg.remainingSeconds)}s left`}
                      )
                    </span>
                    <span className={"font-mono font-bold " + (net >= 0 ? "text-emerald-400" : "text-rose-400")}>
                      {net >= 0 ? "+" : ""}${net.toFixed(2)}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : null}
        </article>

        {/* Weapon & Small-Account Growth Controls */}
        <article className="rounded-2xl border border-slate-800 bg-slate-900/85 p-3.5">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-200">
            Growth Weapon &amp; Confluence Controls
          </h3>

          <div className="mb-3 flex flex-wrap gap-1.5 text-[11px]">
            {(Object.keys(SQUEEZE_WEAPON_META) as SqueezeWeaponId[]).map((wid) => {
              const info = SQUEEZE_WEAPON_META[wid];
              return (
                <button
                  key={wid}
                  type="button"
                  onClick={() => setWeapon(wid)}
                  className={
                    "rounded-lg px-2.5 py-1 font-medium transition " +
                    (weapon === wid
                      ? "border border-cyan-400/60 bg-cyan-500/20 text-cyan-200"
                      : "border border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200")
                  }
                >
                  {info.code} · {info.name}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
            <label className="rounded-xl border border-slate-800 bg-slate-950 p-2">
              <span className="block text-[10px] text-slate-400">Seed Stake ($)</span>
              <input
                type="number"
                step="0.05"
                min={SQUEEZE_BASE_STAKE}
                max={SQUEEZE_MAX_BASE_STAKE}
                value={baseStake}
                onChange={(e) =>
                  setBaseStake(clampSq(Number(e.target.value) || SQUEEZE_BASE_STAKE, SQUEEZE_BASE_STAKE, SQUEEZE_MAX_BASE_STAKE))
                }
                className="mt-1 w-full bg-transparent font-mono text-xs font-semibold text-slate-100 outline-none"
              />
            </label>

            <label className="rounded-xl border border-slate-800 bg-slate-950 p-2">
              <span className="block text-[10px] text-slate-400">Ladder Steps</span>
              <select
                value={maxSteps}
                onChange={(e) => setMaxSteps(Number(e.target.value) as 1 | 2 | 3)}
                className="mt-1 w-full bg-slate-950 font-mono text-xs font-semibold text-slate-100 outline-none"
              >
                <option value={1}>1 Step (Flat)</option>
                <option value={2}>2 Steps (Freeroll)</option>
                <option value={3}>3 Steps (Vault Surge)</option>
              </select>
            </label>

            <label className="rounded-xl border border-slate-800 bg-slate-950 p-2">
              <span className="block text-[10px] text-slate-400">Vault Lock (%)</span>
              <input
                type="number"
                step="5"
                min={25}
                max={75}
                value={vaultLockPct}
                onChange={(e) => setVaultLockPct(clampSq(Number(e.target.value) || 50, 25, 75))}
                className="mt-1 w-full bg-transparent font-mono text-xs font-semibold text-emerald-300 outline-none"
              />
            </label>

            <label className="rounded-xl border border-slate-800 bg-slate-950 p-2">
              <span className="block text-[10px] text-slate-400">Min Score (40–90)</span>
              <input
                type="number"
                step="2"
                min={40}
                max={90}
                value={minScore}
                onChange={(e) => setMinScore(clampSq(Number(e.target.value) || SQUEEZE_DEFAULT_MIN_SCORE, 40, 90))}
                className="mt-1 w-full bg-transparent font-mono text-xs font-semibold text-cyan-300 outline-none"
              />
            </label>

            <label className="rounded-xl border border-slate-800 bg-slate-950 p-2">
              <span className="block text-[10px] text-slate-400">Session SL ($)</span>
              <input
                type="number"
                step="0.35"
                min="0.35"
                value={stopLossUsd}
                onChange={(e) => setStopLossUsd(Math.max(0.35, Number(e.target.value) || SQUEEZE_DEFAULT_SL_USD))}
                className="mt-1 w-full bg-transparent font-mono text-xs font-semibold text-rose-300 outline-none"
              />
            </label>

            <label className="rounded-xl border border-slate-800 bg-slate-950 p-2">
              <span className="block text-[10px] text-slate-400">Session TP ($)</span>
              <input
                type="number"
                step="0.35"
                min="0.35"
                value={takeProfitUsd}
                onChange={(e) => setTakeProfitUsd(Math.max(0.35, Number(e.target.value) || SQUEEZE_DEFAULT_TP_USD))}
                className="mt-1 w-full bg-transparent font-mono text-xs font-semibold text-emerald-300 outline-none"
              />
            </label>
          </div>
        </article>

        {/* 10-Market Live Retail Confluence Matrix */}
        <article className="rounded-2xl border border-slate-800 bg-slate-900/85 p-3.5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
              10-Market Live Squeeze &amp; Smart-Money Scanner
            </h3>
            <span className="text-[10px] text-slate-400">
              Red Dot = Coiled · Green Fire = Breakout · Purple = SMC Liquidity Sweep
            </span>
          </div>

          <div className="grid gap-2 sm:grid-cols-2">
            {rows.map((r) => {
              const tel = r.telemetry;
              const val = r.valuation;
              const bp = r.blueprint;
              const dec = decimalsForPip(r.pipSize);
              const hot = Boolean(tel && tel.signalKind !== "SCANNING" && tel.confluenceScore >= minScore);
              const selected = focusedRow?.symbol === r.symbol;

              return (
                <div
                  key={r.symbol}
                  onClick={() => setFocusedSymbol(r.symbol)}
                  className={
                    "cursor-pointer rounded-xl border p-2.5 text-xs transition " +
                    (selected
                      ? "border-cyan-400/60 bg-slate-950 shadow"
                      : hot
                        ? "border-emerald-500/45 bg-emerald-950/15 hover:border-emerald-400/60"
                        : "border-slate-800 bg-slate-950/75 hover:border-slate-700")
                  }
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={
                          "inline-block h-2.5 w-2.5 rounded-full " +
                          (tel?.squeezeFired
                            ? "bg-emerald-400 shadow-[0_0_8px_#34d399]"
                            : tel?.sweep
                              ? "bg-purple-400 shadow-[0_0_8px_#c084fc]"
                              : tel?.squeezeOn
                                ? "bg-rose-500"
                                : "bg-slate-600")
                        }
                      />
                      <span className="font-bold text-slate-100">{r.symbol}</span>
                      <span className="text-[10px] text-slate-400">{r.label}</span>
                    </div>

                    <span className="font-mono text-xs text-slate-200">
                      {r.spot !== null ? r.spot.toFixed(dec) : `${r.samples}/${SQUEEZE_WARM_TICKS}t`}
                    </span>
                  </div>

                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                    <span
                      className={
                        "rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold " +
                        (tel?.direction === "BULL"
                          ? "bg-emerald-500/15 text-emerald-300"
                          : "bg-rose-500/15 text-rose-300")
                      }
                    >
                      {tel ? `${tel.direction} · ${tel.signalKind.replace(/_/g, " ")}` : "SEEDING"}
                    </span>

                    <span
                      className={
                        "font-mono font-bold " +
                        (hot ? "text-emerald-400" : "text-slate-300")
                      }
                    >
                      Score {tel ? `${tel.confluenceScore}/100` : "—"}
                    </span>

                    <span className="font-mono text-[10px] text-amber-200">
                      {val
                        ? `Win +$${val.maxNetProfit.toFixed(2)} (${val.payoutMultiple}×)`
                        : bp
                          ? bp.legs[0].label
                          : "—"}
                    </span>

                    <button
                      type="button"
                      disabled={!connected || !r.ready || activeRound !== null}
                      onClick={(e) => {
                        e.stopPropagation();
                        void executeSqueezeRound(r.symbol, "manual");
                      }}
                      className="rounded-lg border border-cyan-500/45 bg-cyan-500/15 px-2.5 py-1 text-[10px] font-bold text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40"
                    >
                      Fire S{ladder.currentStep}
                    </button>
                  </div>

                  {r.errorNote ? (
                    <div className="mt-1 truncate text-[10px] text-amber-300">{r.errorNote}</div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </article>

        {/* Execution Audit Log & Export CSV */}
        <article className="rounded-2xl border border-slate-800 bg-slate-900/85 p-3.5">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
              Execution &amp; Vault Audit Log ({auditLogs.length})
            </h3>
            <button
              type="button"
              disabled={auditLogs.length === 0}
              onClick={handleExportCsv}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:border-slate-500 disabled:opacity-40"
            >
              Export CSV
            </button>
          </div>

          {auditLogs.length === 0 ? (
            <p className="text-xs text-slate-400">
              No trades fired yet in this session. Arm AUTO-EXEC or click any Fire button above.
            </p>
          ) : (
            <div className="max-h-52 space-y-1.5 overflow-y-auto pr-1 text-[11px]">
              {auditLogs.slice(0, 40).map((log) => (
                <div
                  key={log.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800/90 bg-slate-950/75 px-2.5 py-1.5"
                >
                  <div className="min-w-0 flex-1">
                    <span className="font-mono text-[10px] text-slate-400">
                      {log.timestampIso.slice(11, 19)}{" "}
                    </span>
                    <span className="font-semibold text-cyan-300">
                      [{log.event} · {log.symbol}]
                    </span>{" "}
                    <span className="text-slate-300">{log.summary}</span>
                  </div>
                  {log.event === "SETTLED" || log.event === "VAULT_LOCK" ? (
                    <span
                      className={
                        "font-mono font-bold " +
                        (log.netPnl >= 0 ? "text-emerald-400" : "text-rose-400")
                      }
                    >
                      {log.netPnl >= 0 ? "+" : ""}${log.netPnl.toFixed(2)}
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </article>
      </div>

      {/* Real Account Guard Modal */}
      {realModalOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-rose-500/50 bg-slate-900 p-4 shadow-2xl">
            <h3 className="text-sm font-bold text-rose-300">Confirm LIVE Real-Money Execution</h3>
            <p className="mt-1.5 text-xs text-slate-300">
              Account <span className="font-mono font-semibold">{accountId}</span> is a REAL account. Type{" "}
              <span className="font-mono font-bold text-white">REAL</span> below to unlock execution.
            </p>
            <input
              type="text"
              value={realConfirmText}
              onChange={(e) => setRealConfirmText(e.target.value)}
              placeholder="Type REAL"
              className="mt-3 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white outline-none"
            />
            <div className="mt-3 flex justify-end gap-2 text-xs">
              <button
                type="button"
                onClick={() => setRealModalOpen(false)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={realConfirmText.trim() !== "REAL"}
                onClick={() => {
                  realOkRef.current = true;
                  setRealOk(true);
                  setRealModalOpen(false);
                  armedRef.current = true;
                  setArmed(true);
                }}
                className="rounded-lg bg-rose-600 px-3 py-1.5 font-bold text-white disabled:opacity-40"
              >
                Unlock Real Account
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
