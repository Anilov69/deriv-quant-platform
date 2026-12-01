/**
 * Page 12 — THE OMEGA SINGULARITY ENGINE: FINAL BOSS (#/omega-singularity).
 *
 * Crowning Final Boss of the Deriv Quantitative Suite:
 * - Streams 12 independent synthetic PRNG processes concurrently (1HZ*, R_*, JD*).
 * - Executes Cross-Symbol Entangled Dispersion Bundles (symQuiet i* != symSurge j*)
 *   in one atomic `quoteBundle` + `Promise.allSettled` transaction!
 * - Online Bayesian Beta-Bernoulli Thompson Bandit Meta-Brain (Σ-1..Σ-4) updates
 *   posteriors after every settled round.
 * - Peters (2019) Ergodic Vault-Floor Ratchet + 100%-House-Funded 9.09x Supernova
 *   & 4% ACCU Reactor (strictly ZERO Martingale; all fast 1t–10t durations).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";
import type { Account, ContractOffer, DerivSession, Quote, QuoteRequest, Tick } from "@/deriv";
import { DerivError, isRateLimit } from "@/deriv";
import SingularityBossCanvas from "@/components/SingularityBossCanvas";
import {
  BOSS_ARM_META,
  BOSS_BASE_STAKE,
  BOSS_COOLDOWN_MS,
  BOSS_DEFAULT_MIN_EIGEN_SCORE,
  BOSS_DEFAULT_SL_USD,
  BOSS_DEFAULT_TP_USD,
  BOSS_DISPATCH_MS,
  BOSS_INTERLEAVED_SYMBOLS,
  BOSS_MAX_BASE_STAKE,
  BOSS_REACTOR_UNLOCK_USD,
  BOSS_SEED_TICKS,
  BOSS_STAGGER_MS,
  BOSS_SYMBOLS,
  BOSS_UNIVERSE,
  BOSS_WARM_TICKS,
  analyzeBossMarketNode,
  banditPosteriorMean,
  buildBossAuditCsv,
  clampBoss,
  computeBossSessionSummary,
  computeErgodicVaultState,
  decimalsForPip,
  defaultBossCapabilities,
  evaluateBossBlueprintQuotes,
  extractBossCapabilities,
  makeInitialBanditState,
  round2,
  sanitizeBossBarrier,
  synthesizeBossConstellation,
  updateBanditPosterior,
} from "@/utils/singularityBossMath";
import type {
  BossArmFilter,
  BossArmId,
  BossAuditEntry,
  BossBanditState,
  BossBlueprint,
  BossJointValuation,
  BossLegSpec,
  BossMarketNode,
  BossSymbolCaps,
} from "@/utils/singularityBossMath";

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

interface LiveBossLeg {
  spec: BossLegSpec;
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
  remainingTicks: number;
  remainingSeconds: number;
  ticksObserved: number;
}

interface ActiveBossRound {
  roundId: number;
  blueprint: BossBlueprint;
  valuation: BossJointValuation;
  openedAt: number;
  legs: LiveBossLeg[];
}

interface ParsedPoc {
  contractId: number;
  buyPrice: number;
  payout: number;
  bidPrice: number;
  sellPrice: number | null;
  profit: number | null;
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

function makeInitialNodes(): BossMarketNode[] {
  return BOSS_UNIVERSE.map((m) => analyzeBossMarketNode([], m.symbol, m.defaultPip));
}

export default function SingularityBossPage({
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
  // 1. ALL useRef declarations strictly hoisted at the top
  const aliveRef = useRef<boolean>(true);
  const connectedRef = useRef<boolean>(connected);
  const accountKindRef = useRef<string>(accountKind);
  const currencyRef = useRef<string>(currency || "USD");
  const balanceRef = useRef<number | null>(balance);

  const armedRef = useRef<boolean>(false);
  const realOkRef = useRef<boolean>(false);
  const execBusyRef = useRef<boolean>(false);
  const quoteBusyRef = useRef<boolean>(false);
  const cooldownUntilRef = useRef<number>(0);

  const baseStakeRef = useRef<number>(BOSS_BASE_STAKE);
  const armFilterRef = useRef<BossArmFilter>("auto");
  const reactorEnabledRef = useRef<boolean>(true);
  const oneToOneLockRef = useRef<boolean>(false);
  const minEigenScoreRef = useRef<number>(BOSS_DEFAULT_MIN_EIGEN_SCORE);
  const stopLossUsdRef = useRef<number>(BOSS_DEFAULT_SL_USD);
  const takeProfitUsdRef = useRef<number>(BOSS_DEFAULT_TP_USD);

  const historiesRef = useRef<Map<string, Tick[]>>(new Map());
  const nodesMapRef = useRef<Map<string, BossMarketNode>>(
    new Map(BOSS_UNIVERSE.map((m) => [m.symbol, analyzeBossMarketNode([], m.symbol, m.defaultPip)])),
  );
  const capsMapRef = useRef<Map<string, BossSymbolCaps>>(
    new Map(BOSS_UNIVERSE.map((m) => [m.symbol, defaultBossCapabilities(m.symbol)])),
  );
  const capsLoadingRef = useRef<Set<string>>(new Set());
  const minBarrierFloorRef = useRef<Map<string, number>>(new Map());
  const subIdsRef = useRef<Map<string, string>>(new Map());
  const streamGenRef = useRef<number>(0);
  const staggerTimersRef = useRef<number[]>([]);

  const banditRef = useRef<BossBanditState>(makeInitialBanditState());
  const roundPnlsRef = useRef<number[]>([]);
  const peakSessionPnlRef = useRef<number>(0);
  const manualVaultFloorRef = useRef<number>(0);

  const activeRoundRef = useRef<ActiveBossRound | null>(null);
  const finalizedRoundIdsRef = useRef<Set<number>>(new Set());
  const roundCounterRef = useRef<number>(0);
  const auditCounterRef = useRef<number>(0);

  // 2. React State
  const [armed, setArmed] = useState<boolean>(false);
  const [realOk, setRealOk] = useState<boolean>(false);
  const [realModalOpen, setRealModalOpen] = useState<boolean>(false);
  const [realConfirmText, setRealConfirmText] = useState<string>("");

  const [baseStake, setBaseStake] = useState<number>(BOSS_BASE_STAKE);
  const [armFilter, setArmFilter] = useState<BossArmFilter>("auto");
  const [reactorEnabled, setReactorEnabled] = useState<boolean>(true);
  const [oneToOneLock, setOneToOneLock] = useState<boolean>(false);
  const [minEigenScore, setMinEigenScore] = useState<number>(BOSS_DEFAULT_MIN_EIGEN_SCORE);
  const [stopLossUsd, setStopLossUsd] = useState<number>(BOSS_DEFAULT_SL_USD);
  const [takeProfitUsd, setTakeProfitUsd] = useState<number>(BOSS_DEFAULT_TP_USD);

  const [nodes, setNodes] = useState<BossMarketNode[]>(() => makeInitialNodes());
  const [bandit, setBandit] = useState<BossBanditState>(() => makeInitialBanditState());
  const [roundPnls, setRoundPnls] = useState<number[]>([]);
  const [peakSessionPnl, setPeakSessionPnl] = useState<number>(0);
  const [manualVaultFloor, setManualVaultFloor] = useState<number>(0);

  const [previewValuation, setPreviewValuation] = useState<BossJointValuation | null>(null);
  const [activeRound, setActiveRound] = useState<ActiveBossRound | null>(null);
  const [auditLogs, setAuditLogs] = useState<BossAuditEntry[]>([]);
  const [statusBanner, setStatusBanner] = useState<string>(
    "Paused — seeding 12-Market Cross-Symbol Dispersion Ring & 4-Arm Thompson Bandit Meta-Brain.",
  );
  const [breakerNotice, setBreakerNotice] = useState<string | null>(null);
  const [showTheorems, setShowTheorems] = useState<boolean>(false);

  // Mirror state into refs synchronously
  connectedRef.current = connected;
  accountKindRef.current = accountKind;
  currencyRef.current = currency || "USD";
  balanceRef.current = balance;
  armedRef.current = armed;
  realOkRef.current = realOk;
  baseStakeRef.current = clampBoss(baseStake, BOSS_BASE_STAKE, BOSS_MAX_BASE_STAKE);
  armFilterRef.current = armFilter;
  reactorEnabledRef.current = reactorEnabled;
  oneToOneLockRef.current = oneToOneLock;
  minEigenScoreRef.current = clampBoss(minEigenScore, 40, 92);
  stopLossUsdRef.current = Math.max(0.35, stopLossUsd);
  takeProfitUsdRef.current = Math.max(0.35, takeProfitUsd);

  const sessionSummary = useMemo(() => computeBossSessionSummary(roundPnls), [roundPnls]);
  const vaultState = useMemo(
    () => computeErgodicVaultState(sessionSummary.netPnl, peakSessionPnl, manualVaultFloor),
    [manualVaultFloor, peakSessionPnl, sessionSummary.netPnl],
  );

  const constellation = useMemo(
    () =>
      synthesizeBossConstellation({
        nodes,
        capsMap: capsMapRef.current,
        bandit,
        vault: vaultState,
        baseStake,
        armFilter,
        reactorEnabled,
        minBarrierFloors: minBarrierFloorRef.current,
      }),
    [armFilter, bandit, baseStake, nodes, reactorEnabled, vaultState],
  );

  const appendAudit = useCallback((entry: Omit<BossAuditEntry, "id" | "timestampIso">) => {
    auditCounterRef.current += 1;
    const item: BossAuditEntry = {
      ...entry,
      id: auditCounterRef.current,
      timestampIso: new Date().toISOString(),
    };
    setAuditLogs((prev) => [item, ...prev].slice(0, 250));
  }, []);

  const publishNodes = useCallback(() => {
    setNodes(BOSS_UNIVERSE.map((m) => nodesMapRef.current.get(m.symbol) ?? analyzeBossMarketNode([], m.symbol, m.defaultPip)));
  }, []);

  const recomputeNode = useCallback((symbol: string) => {
    const hist = historiesRef.current.get(symbol) ?? [];
    const caps = capsMapRef.current.get(symbol) ?? defaultBossCapabilities(symbol);
    const node = analyzeBossMarketNode(hist, symbol, caps.pipSize);
    nodesMapRef.current.set(symbol, node);
  }, []);

  // Quote single-symbol, cross-symbol bundle (symA != symB), or ACCU blueprint with barrier self-healing
  const priceBossBlueprint = useCallback(
    async (baseBp: BossBlueprint): Promise<BossJointValuation | null> => {
      const session = sessionRef.current;
      if (!session || !connectedRef.current) return null;

      const sendOnce = async (bp: BossBlueprint): Promise<BossJointValuation | null> => {
        let quotes: Quote[];
        if (bp.legs.length === 1 && bp.legs[0].contractType === "ACCU") {
          const leg = bp.legs[0];
          const q = await session.quoteAccumulator({
            symbol: leg.symbol,
            stake: leg.stake,
            currency: currencyRef.current,
            growthRate: leg.growthRate ?? 0.04,
            takeProfit: leg.takeProfitUsd ?? round2(leg.stake * 0.4),
          });
          quotes = [q];
        } else {
          const reqs: QuoteRequest[] = bp.legs.map((leg) => ({
            symbol: leg.symbol,
            contract: leg.contractType,
            barrier: leg.barrier,
            duration: leg.duration,
            durationUnit: leg.durationUnit,
            stake: leg.stake,
            currency: currencyRef.current,
          }));
          quotes = reqs.length === 1 ? [await session.quote(reqs[0])] : await session.quoteBundle(reqs);
        }

        return evaluateBossBlueprintQuotes({
          blueprint: bp,
          quotes,
          nodesMap: nodesMapRef.current,
          minEigenScore: minEigenScoreRef.current,
          referenceBankrollUsd: balanceRef.current && balanceRef.current > 0 ? Math.min(25, balanceRef.current) : 13.0,
        });
      };

      try {
        return await sendOnce(baseBp);
      } catch (err) {
        if (isRateLimit(err)) return null;
        const msg = err instanceof Error ? err.message : String(err);
        const hint = parseMinBarrierHint(msg);
        if (/barrier/i.test(msg)) {
          const adjustedLegs = baseBp.legs.map((leg) => {
            if (leg.barrierOffset <= 0 || leg.polarity === 0) return leg;
            const caps = capsMapRef.current.get(leg.symbol) ?? defaultBossCapabilities(leg.symbol);
            const raised =
              hint !== null
                ? Math.max(hint + caps.pipSize * 2, leg.barrierOffset * 1.15)
                : leg.barrierOffset * 1.28;
            minBarrierFloorRef.current.set(leg.symbol, raised);
            const clean = sanitizeBossBarrier(raised, caps.pipSize, leg.polarity as 1 | -1, 20, raised);
            return { ...leg, barrier: clean.barrier, barrierOffset: clean.offset };
          });
          // Preserve b_inner < b_outer on subordinate_shield
          if (baseBp.arm === "subordinate_shield" && adjustedLegs.length === 2) {
            const caps = capsMapRef.current.get(baseBp.primarySymbol) ?? defaultBossCapabilities(baseBp.primarySymbol);
            const inOff = adjustedLegs[1].barrierOffset;
            const outRaw = Math.max(inOff + caps.pipSize * 2, inOff / 0.86);
            const cleanOut = sanitizeBossBarrier(
              outRaw,
              caps.pipSize,
              adjustedLegs[0].polarity as 1 | -1,
              22,
              outRaw,
            );
            adjustedLegs[0] = { ...adjustedLegs[0], barrier: cleanOut.barrier, barrierOffset: cleanOut.offset };
          }
          try {
            return await sendOnce({ ...baseBp, legs: adjustedLegs });
          } catch {
            return null;
          }
        }
        return null;
      }
    },
    [sessionRef],
  );

  // Execute Singularity Round (Cross-Symbol or Single-Symbol Atomic Burst!)
  const executeBossRound = useCallback(
    async (origin: "auto" | "manual", forcedSymbol?: string) => {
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

      const curNet = roundPnlsRef.current.reduce((a, b) => a + b, 0);
      const curVault = computeErgodicVaultState(curNet, peakSessionPnlRef.current, manualVaultFloorRef.current);
      const liveNodes = BOSS_UNIVERSE.map(
        (m) => nodesMapRef.current.get(m.symbol) ?? analyzeBossMarketNode([], m.symbol, m.defaultPip),
      );
      const synth = synthesizeBossConstellation({
        nodes: liveNodes,
        capsMap: capsMapRef.current,
        bandit: banditRef.current,
        vault: curVault,
        baseStake: baseStakeRef.current,
        armFilter: armFilterRef.current,
        reactorEnabled: reactorEnabledRef.current,
        minBarrierFloors: minBarrierFloorRef.current,
        forcedSymbol,
      });

      const bp = synth.best;
      if (!bp) return;
      if (origin === "auto" && bp.eigenScore < minEigenScoreRef.current) return;

      execBusyRef.current = true;
      try {
        const val = await priceBossBlueprint(bp);
        if (!val) return;
        setPreviewValuation(val);

        if (origin === "auto" && !val.qualifies) {
          return;
        }

        const buyOutcomes = await Promise.allSettled(
          val.quotes.map((q) => session.buy(q.id, q.ask)),
        );

        const liveLegs: LiveBossLeg[] = [];
        for (let i = 0; i < buyOutcomes.length; i += 1) {
          const outcome = buyOutcomes[i];
          if (outcome.status === "fulfilled" && outcome.value > 0) {
            const cid = outcome.value;
            const q = val.quotes[i];
            const spec = val.blueprint.legs[i];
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
              peakBidPrice: q.ask,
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
          const rej = buyOutcomes.find((o) => o.status === "rejected") as PromiseRejectedResult | undefined;
          const msg = rej?.reason instanceof Error ? rej.reason.message : "Purchase rejected by Deriv.";
          if (origin === "manual") onNotice(msg, "bad");
          return;
        }

        roundCounterRef.current += 1;
        const round: ActiveBossRound = {
          roundId: roundCounterRef.current,
          blueprint: val.blueprint,
          valuation: val,
          openedAt: Date.now(),
          legs: liveLegs,
        };

        activeRoundRef.current = round;
        setActiveRound(round);

        const symLabel = val.blueprint.secondarySymbol
          ? `${val.blueprint.secondarySymbol} ⊥ ${val.blueprint.primarySymbol}`
          : val.blueprint.primarySymbol;

        appendAudit({
          event: "ENTANGLE_FIRE",
          armCode: val.blueprint.armCode,
          symbolsLabel: symLabel,
          eigenScore: val.blueprint.eigenScore,
          totalStake: round2(liveLegs.reduce((s, l) => s + l.buyPrice, 0)),
          netPnl: 0,
          summary: `${origin.toUpperCase()} [${val.blueprint.armName}] — ${val.blueprint.rationale}`,
        });

        setStatusBanner(
          `IGNITED ${val.blueprint.armCode} on ${symLabel} (${liveLegs.length} leg(s), 2× Target +$${val.doubleWinNet.toFixed(2)})!`,
        );
      } finally {
        execBusyRef.current = false;
      }
    },
    [appendAudit, onConnect, onNotice, priceBossBlueprint, sessionRef],
  );

  // Live proposal_open_contract Settlement, Bandit Posterior Update & Optional 1:1 Lock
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
      const peakBidPrice = Math.max(leg.peakBidPrice, bidPrice);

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

      const updatedLeg: LiveBossLeg = {
        ...leg,
        buyPrice,
        payout,
        bidPrice,
        peakBidPrice,
        isValidToSell: frame.isValidToSell,
        isSold: frame.isSold,
        settledProfit,
        remainingTicks,
        remainingSeconds,
      };

      const nextLegs = round.legs.map((l, i) => (i === idx ? updatedLeg : l));
      const nextRound: ActiveBossRound = { ...round, legs: nextLegs };

      // Check if ALL legs in the entangled round have settled!
      if (nextLegs.every((l) => l.isSold)) {
        if (finalizedRoundIdsRef.current.has(round.roundId)) return;
        finalizedRoundIdsRef.current.add(round.roundId);
        activeRoundRef.current = null;
        setActiveRound(null);

        const roundNet = round2(nextLegs.reduce((s, l) => s + l.settledProfit, 0));
        const totalCost = round2(nextLegs.reduce((s, l) => s + l.buyPrice, 0));

        roundPnlsRef.current = [...roundPnlsRef.current, roundNet];
        setRoundPnls(roundPnlsRef.current.slice());

        // Online Bayesian Thompson Bandit update!
        const nextBandit = updateBanditPosterior(banditRef.current, round.blueprint.arm, roundNet);
        banditRef.current = nextBandit;
        setBandit(nextBandit);

        const summaryAfter = computeBossSessionSummary(roundPnlsRef.current);
        if (summaryAfter.netPnl > peakSessionPnlRef.current) {
          peakSessionPnlRef.current = summaryAfter.netPnl;
          setPeakSessionPnl(summaryAfter.netPnl);
        }
        cooldownUntilRef.current = Date.now() + BOSS_COOLDOWN_MS;

        const symLabel = round.blueprint.secondarySymbol
          ? `${round.blueprint.secondarySymbol} ⊥ ${round.blueprint.primarySymbol}`
          : round.blueprint.primarySymbol;

        appendAudit({
          event: "ROUND_SETTLED",
          armCode: round.blueprint.armCode,
          symbolsLabel: symLabel,
          eigenScore: round.blueprint.eigenScore,
          totalStake: totalCost,
          netPnl: roundNet,
          summary: `${round.blueprint.armCode} settled ${roundNet >= 0 ? "+" : ""}$${roundNet.toFixed(2)} (${nextLegs
            .map((l) => `${l.spec.symbol} ${l.spec.contractType} ${l.settledProfit >= 0 ? "+" : ""}$${l.settledProfit.toFixed(2)}`)
            .join(" | ")})`,
        });

        // Session SL / TP Circuit Breakers
        if (summaryAfter.netPnl <= -Math.abs(stopLossUsdRef.current)) {
          const msg = `Session Stop-Loss tripped (${summaryAfter.netPnl.toFixed(2)} ${currencyRef.current}). Auto-exec disarmed.`;
          armedRef.current = false;
          setArmed(false);
          setBreakerNotice(msg);
          setStatusBanner("Paused — Session Stop-Loss circuit breaker tripped.");
          appendAudit({
            event: "BREAKER",
            armCode: "SL",
            symbolsLabel: "ALL",
            eigenScore: 0,
            totalStake: 0,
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
            armCode: "TP",
            symbolsLabel: "ALL",
            eigenScore: 0,
            totalStake: 0,
            netPnl: summaryAfter.netPnl,
            summary: msg,
          });
          return;
        }

        const nextVault = computeErgodicVaultState(
          summaryAfter.netPnl,
          peakSessionPnlRef.current,
          manualVaultFloorRef.current,
        );
        setStatusBanner(
          `Settled ${roundNet >= 0 ? "+" : ""}$${roundNet.toFixed(2)} — Bandit updated (${round.blueprint.armCode}) · Vault Floor +$${nextVault.effectiveVaultFloor.toFixed(2)} · Free Energy +$${nextVault.freeHouseEnergy.toFixed(2)}.`,
        );
        return;
      }

      // Mid-Flight Exit-Only 1:1 Lock OR ACCU High-Water-Mark Ratchet
      if (!updatedLeg.isSold && !updatedLeg.sellInFlight && updatedLeg.isValidToSell && session) {
        const guardOk =
          updatedLeg.spec.contractType === "ACCU" ||
          (updatedLeg.spec.durationUnit === "t"
            ? updatedLeg.remainingTicks > 1
            : updatedLeg.remainingSeconds > 2);

        const liveNet = round2(bidPrice - buyPrice);
        const peakNet = round2(peakBidPrice - buyPrice);
        const lockTarget = oneToOneLockRef.current ? round2(baseStakeRef.current) : null;

        const hit1to1 = lockTarget !== null && liveNet >= lockTarget - 1e-6;
        const hitAccuRatchet =
          updatedLeg.spec.contractType === "ACCU" &&
          peakNet >= 0.24 &&
          liveNet >= 0.14 &&
          liveNet <= round2(0.75 * peakNet);

        if (guardOk && (hit1to1 || hitAccuRatchet)) {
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
    [appendAudit, sessionRef],
  );

  useEffect(() => {
    bindContractListener(handleContractFrame);
    return () => bindContractListener(null);
  }, [bindContractListener, handleContractFrame]);

  useEffect(() => {
    if (!bindNavigationGuard) return;
    bindNavigationGuard(() =>
      activeRoundRef.current
        ? "Omega Singularity has a live entangled multi-leg round settling — wait a few seconds before leaving."
        : null,
    );
    return () => bindNavigationGuard(null);
  }, [bindNavigationGuard]);

  // Lock 100% of current Session Profit into Ergodic Vault Floor on click!
  const handleLockVaultNow = useCallback(() => {
    if (sessionSummary.netPnl <= manualVaultFloorRef.current) return;
    const locked = round2(sessionSummary.netPnl);
    manualVaultFloorRef.current = locked;
    setManualVaultFloor(locked);
    appendAudit({
      event: "VAULT_LOCK",
      armCode: "ERGODIC",
      symbolsLabel: "VAULT",
      eigenScore: 100,
      totalStake: 0,
      netPnl: locked,
      summary: `Locked +$${locked.toFixed(2)} permanently into Ergodic Vault Floor.`,
    });
    setStatusBanner(`Ergodic Vault Floor ratcheted permanently to +$${locked.toFixed(2)}!`);
  }, [appendAudit, sessionSummary.netPnl]);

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
          (l.spec.contractType === "ACCU" ||
            (l.spec.durationUnit === "t" ? l.remainingTicks > 1 : l.remainingSeconds > 2));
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
      armCode: "EMERGENCY",
      symbolsLabel: "ALL",
      eigenScore: 0,
      totalStake: 0,
      netPnl: 0,
      summary: `FLATTEN ALL triggered (${sold} leg(s) sold).`,
    });
  }, [appendAudit, sessionRef]);

  // 12-Market Concurrent Seed & Live Streaming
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
      if (!BOSS_SYMBOLS.includes(sym)) return;

      const prev = historiesRef.current.get(sym) ?? [];
      historiesRef.current.set(sym, [...prev.slice(-129), tick]);

      const round = activeRoundRef.current;
      if (round) {
        round.legs = round.legs.map((l) =>
          l.isSold || l.spec.symbol !== sym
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

      recomputeNode(sym);
      publishNodes();
    };

    const startSym = async (sym: string) => {
      if (!aliveRef.current || gen !== streamGenRef.current) return;

      if (!capsLoadingRef.current.has(sym)) {
        capsLoadingRef.current.add(sym);
        session
          .contractsFor(sym)
          .then((offers: ContractOffer[]) => {
            if (!aliveRef.current || gen !== streamGenRef.current) return;
            capsMapRef.current.set(sym, extractBossCapabilities(sym, offers));
            recomputeNode(sym);
            publishNodes();
          })
          .catch(() => undefined)
          .finally(() => {
            capsLoadingRef.current.delete(sym);
          });
      }

      try {
        const hist = await session.history(sym, BOSS_SEED_TICKS, "ticks");
        if (!aliveRef.current || gen !== streamGenRef.current) return;
        historiesRef.current.set(sym, mergeTicks(historiesRef.current.get(sym) ?? [], hist));
        recomputeNode(sym);
        publishNodes();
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
          // Non-fatal
        }
      }
    };

    BOSS_INTERLEAVED_SYMBOLS.forEach((sym, idx) => {
      if (idx === 0) {
        void startSym(sym);
      } else {
        const tid = window.setTimeout(() => {
          staggerTimersRef.current = staggerTimersRef.current.filter((x) => x !== tid);
          void startSym(sym);
        }, idx * BOSS_STAGGER_MS);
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
  }, [accountId, connected, publishNodes, recomputeNode, sessionRef]);

  // Direct In-Memory Atomic Singularity Dispatcher & Live Top-Blueprint Previewer
  useEffect(() => {
    if (!connected) return;

    const interval = window.setInterval(async () => {
      if (!connectedRef.current || execBusyRef.current || quoteBusyRef.current) return;
      if (activeRoundRef.current !== null) return;

      const curNet = roundPnlsRef.current.reduce((a, b) => a + b, 0);
      const curVault = computeErgodicVaultState(curNet, peakSessionPnlRef.current, manualVaultFloorRef.current);
      const liveNodes = BOSS_UNIVERSE.map(
        (m) => nodesMapRef.current.get(m.symbol) ?? analyzeBossMarketNode([], m.symbol, m.defaultPip),
      );
      const warmCountNow = liveNodes.filter((n) => n.ready).length;
      if (warmCountNow === 0) return;

      const synth = synthesizeBossConstellation({
        nodes: liveNodes,
        capsMap: capsMapRef.current,
        bandit: banditRef.current,
        vault: curVault,
        baseStake: baseStakeRef.current,
        armFilter: armFilterRef.current,
        reactorEnabled: reactorEnabledRef.current,
        minBarrierFloors: minBarrierFloorRef.current,
      });

      if (!synth.best) return;

      // 1. Direct Atomic Auto-Execution when Eigen-Score >= minEigenScore!
      if (armedRef.current && Date.now() >= cooldownUntilRef.current) {
        if (synth.best.eigenScore >= minEigenScoreRef.current) {
          await executeBossRound("auto");
          return;
        }
        setStatusBanner(
          `AUTO-EXEC: ARMED (${warmCountNow}/12 orbital nodes) — top Eigen-Score ${synth.best.eigenScore}/100 (${synth.best.armCode}); gate >= ${minEigenScoreRef.current}…`,
        );
      }

      // 2. Refresh live quote preview on the top synthesized Boss blueprint
      quoteBusyRef.current = true;
      try {
        const val = await priceBossBlueprint(synth.best);
        if (val) setPreviewValuation(val);
      } finally {
        quoteBusyRef.current = false;
      }
    }, BOSS_DISPATCH_MS);

    return () => window.clearInterval(interval);
  }, [connected, executeBossRound, priceBossBlueprint]);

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
      setStatusBanner("AUTO-EXEC: PAUSED — 12-Node Cross-Symbol Singularity Ring remains live.");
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
      `AUTO-EXEC: ARMED — Entangling Cross-Symbol Dispersion & Thompson Bandit Arms >= ${minEigenScore}/100.`,
    );
    void executeBossRound("auto");
  }, [accountKind, armed, connected, executeBossRound, minEigenScore, onConnect, realOk]);

  const handleResetSession = useCallback(() => {
    armedRef.current = false;
    setArmed(false);
    roundPnlsRef.current = [];
    setRoundPnls([]);
    peakSessionPnlRef.current = 0;
    manualVaultFloorRef.current = 0;
    setPeakSessionPnl(0);
    setManualVaultFloor(0);
    const freshBandit = makeInitialBanditState();
    banditRef.current = freshBandit;
    setBandit(freshBandit);
    setAuditLogs([]);
    setBreakerNotice(null);
    setStatusBanner("Session, Thompson Bandit Posteriors & Ergodic Vault reset.");
  }, []);

  const handleExportCsv = useCallback(() => {
    if (typeof window === "undefined" || auditLogs.length === 0) return;
    const csv = buildBossAuditCsv(auditLogs);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `omega-singularity-audit-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }, [auditLogs]);

  const warmCount = useMemo(() => nodes.filter((n) => n.ready).length, [nodes]);
  const liveRoundNet = useMemo(() => {
    if (!activeRound) return 0;
    return round2(
      activeRound.legs.reduce(
        (s, l) => s + (l.isSold ? l.settledProfit : l.bidPrice - l.buyPrice),
        0,
      ),
    );
  }, [activeRound]);

  const topBp = constellation.best;

  return (
    <section className="w-full max-w-[100vw] overflow-x-hidden px-3 py-3 sm:px-5">
      <div className="mx-auto max-w-5xl space-y-3.5">
        {!connected ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-fuchsia-400/40 bg-fuchsia-500/10 px-3.5 py-2.5 text-xs text-fuchsia-200">
            <span>Connect your Deriv session to awaken the 12-Market Cross-Symbol Singularity Engine.</span>
            <button
              type="button"
              onClick={onConnect}
              className="rounded-lg bg-fuchsia-400 px-3 py-1.5 font-semibold text-slate-950"
            >
              Connect Deriv
            </button>
          </div>
        ) : null}

        {/* Final Boss Crowning Hero Deck */}
        <article className="rounded-2xl border border-purple-500/35 bg-gradient-to-br from-slate-950 via-indigo-950/45 to-fuchsia-950/35 p-3.5 shadow-2xl">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider">
                <span className="rounded border border-fuchsia-400/50 bg-fuchsia-500/20 px-2 py-0.5 text-fuchsia-200">
                  Page 12 · The True Final Boss
                </span>
                <span className="rounded border border-cyan-400/40 bg-cyan-500/15 px-2 py-0.5 text-cyan-200">
                  Cross-Symbol Dispersion i* ≠ j*
                </span>
                <span className="rounded border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-amber-200">
                  Thompson Bandit × Ergodic Vault
                </span>
              </div>
              <h2 className="mt-1.5 text-base font-extrabold tracking-tight text-white sm:text-lg">
                THE OMEGA SINGULARITY ENGINE
              </h2>
              <p className="mt-0.5 max-w-2xl text-[11px] leading-relaxed text-slate-300">
                Entangles TWO independent synthetic markets simultaneously via Order-Statistic Volatility Dispersion (Quiet Anchor i* ⊥ Surge Spear j*, ~88% covered), governed by an online Bayesian Thompson Bandit and Peters (2019) Ergodic House-Money Vault.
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
                {warmCount}/12 orbital nodes warm · Δρ spread {constellation.dispersionSpread.toFixed(2)}
              </span>
            </div>
          </div>

          {/* Primary Final Boss Action Bar */}
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-purple-500/25 pt-3">
            <button
              type="button"
              onClick={handleToggleArmed}
              className={
                "rounded-xl px-3.5 py-2 text-xs font-bold tracking-wide transition " +
                (armed
                  ? "bg-fuchsia-400 text-slate-950 shadow-[0_0_20px_rgba(232,121,249,0.45)]"
                  : "border border-fuchsia-400/55 bg-fuchsia-500/15 text-fuchsia-200 hover:bg-fuchsia-500/25")
              }
            >
              {armed ? "AUTO-EXEC: ARMED" : "AUTO-EXEC: PAUSED"}
            </button>

            <button
              type="button"
              disabled={!connected || warmCount === 0 || activeRound !== null}
              onClick={() => void executeBossRound("manual")}
              className="rounded-xl border border-cyan-400/55 bg-cyan-500/20 px-3.5 py-2 text-xs font-bold text-cyan-100 shadow hover:bg-cyan-500/30 disabled:opacity-40"
            >
              IGNITE SINGULARITY
            </button>

            {sessionSummary.netPnl > vaultState.effectiveVaultFloor ? (
              <button
                type="button"
                onClick={handleLockVaultNow}
                className="rounded-xl bg-emerald-500 px-3 py-2 text-xs font-bold text-slate-950 shadow hover:bg-emerald-400"
              >
                {`LOCK VAULT (+$${sessionSummary.netPnl.toFixed(2)})`}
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
              onClick={() => setShowTheorems((v) => !v)}
              className="rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-2 text-[11px] text-slate-300 hover:border-slate-500"
            >
              {showTheorems ? "Hide Math Proofs" : "Inspect 4 Theorems"}
            </button>
          </div>

          <div role="status" className="mt-2 text-[11px] text-slate-200">
            {statusBanner}
          </div>

          {breakerNotice ? (
            <div className="mt-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              {breakerNotice}
            </div>
          ) : null}

          {showTheorems ? (
            <div className="mt-3 grid gap-2 rounded-xl border border-purple-500/25 bg-slate-950/90 p-3 text-[11px] leading-relaxed text-slate-300 sm:grid-cols-2">
              {(Object.keys(BOSS_ARM_META) as BossArmId[]).map((aid) => {
                const info = BOSS_ARM_META[aid];
                const post = bandit[aid];
                return (
                  <div key={aid} className="rounded-lg border border-slate-800/90 bg-slate-900/70 p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-fuchsia-300">
                        {info.code} · {info.name}
                      </span>
                      <span className="font-mono text-[10px] text-emerald-300">
                        θ={(banditPosteriorMean(post) * 100).toFixed(1)}%
                      </span>
                    </div>
                    <p className="mt-1 text-slate-400">{info.thesis}</p>
                  </div>
                );
              })}
            </div>
          ) : null}
        </article>

        {/* Centerpiece 60fps 12-Node Entanglement & Thompson Bandit Canvas */}
        <article className="rounded-2xl border border-slate-800 bg-slate-900/85 p-3.5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
              60fps Cross-Market Entanglement Ring &amp; Thompson Bandit Posteriors
            </h3>
            <span className="font-mono text-[10px] text-fuchsia-300">
              {topBp
                ? `${topBp.armCode}: ${topBp.secondarySymbol ? `${topBp.secondarySymbol} ⊥ ${topBp.primarySymbol}` : topBp.primarySymbol} · Eigen ${topBp.eigenScore}/100`
                : "Synthesizing 12-node dispersion matrix…"}
            </span>
          </div>

          <SingularityBossCanvas
            nodes={nodes}
            blueprint={activeRound ? activeRound.blueprint : topBp}
            quietSymbol={constellation.quietAnchor?.symbol ?? null}
            surgeSymbol={constellation.surgeSpear?.symbol ?? null}
            dispersionSpread={constellation.dispersionSpread}
            bandit={bandit}
            vault={vaultState}
            isLiveRound={activeRound !== null}
            liveRoundNet={liveRoundNet}
          />

          {topBp ? (
            <div className="mt-2.5 grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2">
                <div className="text-[10px] text-slate-400">Selected Bandit Arm</div>
                <div className="mt-0.5 font-mono font-bold text-fuchsia-300">
                  {topBp.armCode} · Eigen {topBp.eigenScore}/100
                </div>
                <div className="truncate text-[10px] text-slate-400">{topBp.armName}</div>
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2">
                <div className="text-[10px] text-slate-400">Entangled Pair / Target</div>
                <div className="mt-0.5 font-mono font-bold text-cyan-300">
                  {topBp.secondarySymbol ? `${topBp.secondarySymbol} ⊥ ${topBp.primarySymbol}` : topBp.primarySymbol}
                </div>
                <div className="text-[10px] text-slate-400">
                  Coverage ~{topBp.expectedCoveragePct.toFixed(1)}%
                </div>
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2">
                <div className="text-[10px] text-slate-400">Joint Payoff Envelope</div>
                <div className="mt-0.5 font-mono font-bold text-emerald-300">
                  {previewValuation && previewValuation.blueprint.arm === topBp.arm
                    ? `2× +$${previewValuation.doubleWinNet.toFixed(2)} | Save ${previewValuation.singleSaveNet >= 0 ? "+" : ""}$${previewValuation.singleSaveNet.toFixed(2)}`
                    : `Outlay $${topBp.totalStake.toFixed(2)}`}
                </div>
                <div className="text-[10px] text-slate-400">
                  {previewValuation && previewValuation.blueprint.arm === topBp.arm
                    ? `Ergodic g* ${previewValuation.ergodicLogGrowthBps >= 0 ? "+" : ""}${previewValuation.ergodicLogGrowthBps.toFixed(0)} bps`
                    : "Fast 1t–10t settlement"}
                </div>
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2">
                <div className="text-[10px] text-slate-400">Ergodic Vault Reservoir</div>
                <div className="mt-0.5 font-mono font-bold text-amber-300">
                  Vault +${vaultState.effectiveVaultFloor.toFixed(2)}
                </div>
                <div className="text-[10px] text-slate-400">
                  Free Energy +${vaultState.freeHouseEnergy.toFixed(2)} / ${BOSS_REACTOR_UNLOCK_USD.toFixed(2)}
                </div>
              </div>
            </div>
          ) : null}
        </article>

        {/* Live Session Ledger & Active Entangled Round Telemetry */}
        <article className="rounded-2xl border border-slate-800 bg-slate-900/85 p-3.5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
              Live Session Ledger &amp; Entangled Execution Monitor
            </h3>
            <button
              type="button"
              onClick={handleResetSession}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-[10px] text-slate-300 hover:border-slate-500"
            >
              Reset Session &amp; Bandit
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
              <div className="text-[10px] text-slate-400">Rounds Won / Lost</div>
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
            <div className="mt-2.5 space-y-1.5 rounded-xl border border-fuchsia-400/45 bg-fuchsia-500/10 p-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 font-semibold text-white">
                <span>
                  Active Entangled Round #{activeRound.roundId} · {activeRound.blueprint.armCode} ({activeRound.blueprint.armName})
                </span>
                <span className={"font-mono font-bold " + (liveRoundNet >= 0 ? "text-emerald-300" : "text-rose-300")}>
                  Live MTM {liveRoundNet >= 0 ? "+" : ""}${liveRoundNet.toFixed(2)}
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

        {/* Singularity Arm Filter & Risk Governor */}
        <article className="rounded-2xl border border-slate-800 bg-slate-900/85 p-3.5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
              Thompson Bandit Arm Selector &amp; Ergodic Risk Controls
            </h3>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-amber-200">
              <input
                type="checkbox"
                checked={reactorEnabled}
                onChange={(e) => setReactorEnabled(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-950 text-amber-400"
              />
              <span>Σ-4 House-Energy Supernova (Unlocks at &ge; +$0.70 Free Energy)</span>
            </label>
          </div>

          <div className="mb-3 flex flex-wrap gap-1.5 text-[11px]">
            {(
              [
                { id: "auto", label: "Thompson Bandit Autopilot (All 4 Arms)" },
                { id: "dispersion_entangler", label: "Σ-1 Cross-Symbol Dispersion (i* ≠ j*)" },
                { id: "orthogonal_eigen_lock", label: "Σ-2 Orthogonal Digit × Spear" },
                { id: "subordinate_shield", label: "Σ-3 Subordinate 0%-Double-Loss" },
                { id: "house_singularity_reactor", label: "Σ-4 House-Money Supernova" },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setArmFilter(item.id)}
                className={
                  "rounded-lg px-2.5 py-1 font-medium transition " +
                  (armFilter === item.id
                    ? "border border-fuchsia-400/60 bg-fuchsia-500/20 text-fuchsia-200"
                    : "border border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200")
                }
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <label className="rounded-xl border border-slate-800 bg-slate-950 p-2">
              <span className="block text-[10px] text-slate-400">Leg Stake ($)</span>
              <input
                type="number"
                step="0.05"
                min={BOSS_BASE_STAKE}
                max={BOSS_MAX_BASE_STAKE}
                value={baseStake}
                onChange={(e) =>
                  setBaseStake(clampBoss(Number(e.target.value) || BOSS_BASE_STAKE, BOSS_BASE_STAKE, BOSS_MAX_BASE_STAKE))
                }
                className="mt-1 w-full bg-transparent font-mono text-xs font-semibold text-slate-100 outline-none"
              />
            </label>

            <label className="rounded-xl border border-slate-800 bg-slate-950 p-2">
              <span className="block text-[10px] text-slate-400">Min Eigen-Score (40–92)</span>
              <input
                type="number"
                step="2"
                min={40}
                max={92}
                value={minEigenScore}
                onChange={(e) =>
                  setMinEigenScore(clampBoss(Number(e.target.value) || BOSS_DEFAULT_MIN_EIGEN_SCORE, 40, 92))
                }
                className="mt-1 w-full bg-transparent font-mono text-xs font-semibold text-fuchsia-300 outline-none"
              />
            </label>

            <label className="rounded-xl border border-slate-800 bg-slate-950 p-2">
              <span className="block text-[10px] text-slate-400">Session SL ($)</span>
              <input
                type="number"
                step="0.35"
                min="0.35"
                value={stopLossUsd}
                onChange={(e) => setStopLossUsd(Math.max(0.35, Number(e.target.value) || BOSS_DEFAULT_SL_USD))}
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
                onChange={(e) => setTakeProfitUsd(Math.max(0.35, Number(e.target.value) || BOSS_DEFAULT_TP_USD))}
                className="mt-1 w-full bg-transparent font-mono text-xs font-semibold text-emerald-300 outline-none"
              />
            </label>
          </div>
        </article>

        {/* 12-Market Orbital Dispersion Matrix */}
        <article className="rounded-2xl border border-slate-800 bg-slate-900/85 p-3.5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
              12-Market Order-Statistic Volatility Dispersion Constellation
            </h3>
            <span className="text-[10px] text-slate-400">
              Cyan = Cryo Quiet Anchor i* · Rose = Super-Diffusive Surge Spear j*
            </span>
          </div>

          <div className="grid gap-2 sm:grid-cols-3">
            {nodes.map((n) => {
              const isQuiet = constellation.quietAnchor?.symbol === n.symbol;
              const isSurge = constellation.surgeSpear?.symbol === n.symbol;
              const dec = decimalsForPip(n.pipSize);

              return (
                <div
                  key={n.symbol}
                  className={
                    "rounded-xl border p-2.5 text-xs transition " +
                    (isQuiet
                      ? "border-cyan-400/55 bg-cyan-950/20"
                      : isSurge
                        ? "border-rose-400/55 bg-rose-950/20"
                        : "border-slate-800 bg-slate-950/75")
                  }
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5">
                      <span className="font-bold text-slate-100">{n.symbol}</span>
                      {isQuiet ? (
                        <span className="rounded bg-cyan-500/20 px-1.5 py-0.5 text-[9px] font-bold text-cyan-300">
                          CRYO i*
                        </span>
                      ) : isSurge ? (
                        <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[9px] font-bold text-rose-300">
                          SURGE j*
                        </span>
                      ) : null}
                    </div>
                    <span className="font-mono text-[11px] text-slate-200">
                      {n.spot > 0 ? n.spot.toFixed(dec) : `${n.samples}/${BOSS_WARM_TICKS}t`}
                    </span>
                  </div>

                  <div className="mt-1.5 flex items-center justify-between gap-2 text-[10.5px]">
                    <span className="font-mono text-slate-300">
                      ρ={n.rho.toFixed(2)} · fast={n.fastRho.toFixed(2)}
                    </span>
                    <span className="font-mono text-slate-400">
                      S_d={n.digitEntropyBits.toFixed(2)}b
                    </span>
                    <button
                      type="button"
                      disabled={!connected || !n.ready || activeRound !== null}
                      onClick={() => void executeBossRound("manual", n.symbol)}
                      className="rounded-lg border border-fuchsia-400/45 bg-fuchsia-500/15 px-2 py-0.5 text-[10px] font-bold text-fuchsia-200 hover:bg-fuchsia-500/30 disabled:opacity-40"
                    >
                      Fire
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </article>

        {/* Execution Audit Log & Export CSV */}
        <article className="rounded-2xl border border-slate-800 bg-slate-900/85 p-3.5">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
              Singularity Entanglement Audit Log ({auditLogs.length})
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
              No Singularity rounds executed yet. Arm AUTO-EXEC or click IGNITE SINGULARITY above.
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
                    <span className="font-semibold text-fuchsia-300">
                      [{log.event} · {log.armCode} · {log.symbolsLabel}]
                    </span>{" "}
                    <span className="text-slate-300">{log.summary}</span>
                  </div>
                  {log.event === "ROUND_SETTLED" || log.event === "VAULT_LOCK" ? (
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
                  void executeBossRound("auto");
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
