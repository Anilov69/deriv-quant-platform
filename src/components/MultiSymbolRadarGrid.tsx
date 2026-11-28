import type { ReactElement } from "react";
import type { ParoliTail, ProgressionMode, Step1Tier } from "@/utils/paroliMath";
import { digitMatchesTierTail, tierTailLabel, tierTailShort } from "@/utils/paroliMath";

export interface RadarCardView {
  symbol: string;
  name: string;
  enabled: boolean;
  quote: number | null;
  digit: number | null;
  decimals: number;
  high: number;
  low: number;
  lowStreak: number;
  highStreak: number;
  centerDrought: number;
  entropy?: number;
  cleanDispersion?: boolean;
  impulseRatio?: number;
  efficiencyRatio3?: number;
  momentumReady?: boolean;
  ready: boolean;
  overAvailable: boolean;
  underAvailable: boolean;
  shared: boolean;
  error: string | null;
}

export interface BurstView {
  symbol: string;
  tail: ParoliTail;
  tier?: Step1Tier;
  step: number;
  totalSteps: number;
  stepStake: number;
  stepPayout: number;
  stepStates: Array<"won" | "lost" | "active" | "pending">;
}

export interface Step2Watch {
  hopping: boolean;
  mode: ProgressionMode;
  clusterThreshold: number;
  centerThreshold: number;
  armed: boolean;
}

interface Props {
  cards: RadarCardView[];
  threshold: number;
  tier?: Step1Tier;
  burst: BurstView | null;
  busy: boolean;
  snipeDisabled: boolean;
  step2?: Step2Watch;
  onToggle: (symbol: string) => void;
  onSnipe: (symbol: string) => void;
}

function progressTone(value: number, threshold: number, firing: boolean): string {
  if (firing) return "bg-emerald-400 animate-pulse";
  if (value >= threshold) return "bg-emerald-400";
  if (value >= Math.max(1, threshold - 2)) return "bg-amber-400";
  return "bg-slate-500";
}

function progressWidth(value: number, threshold: number): string {
  const pct = Math.max(0, Math.min(100, (value / Math.max(1, threshold)) * 100));
  return pct.toFixed(0) + "%";
}

function DroughtBar({
  label,
  value,
  threshold,
  firing,
  unavailable,
}: {
  label: string;
  value: number;
  threshold: number;
  firing: boolean;
  unavailable: boolean;
}): ReactElement {
  return (
    <div className="min-w-0">
      <div className="flex items-center justify-between gap-1 text-[9px]">
        <span className={"truncate " + (unavailable ? "text-muted line-through" : "text-slate-400")}>{label}</span>
        <span className={"shrink-0 font-mono " + (firing ? "text-emerald-300" : value >= threshold ? "text-emerald-300" : "text-slate-300")}>
          {unavailable ? "n/a" : value + " / " + threshold}
        </span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-line">
        <div
          className={"h-full rounded-full transition-all " + progressTone(value, threshold, firing)}
          style={{ width: unavailable ? "0%" : progressWidth(value, threshold) }}
        />
      </div>
    </div>
  );
}

function DigitBadge({ digit, tier }: { digit: number | null; tier: Step1Tier }): ReactElement {
  if (digit === null) return <span className="rounded border border-line px-2 py-0.5 font-mono text-sm text-muted">-</span>;
  const tone = digitMatchesTierTail(digit, tier, "over")
    ? "border-emerald-400/50 bg-emerald-400/10 text-emerald-300"
    : digitMatchesTierTail(digit, tier, "under")
      ? "border-sky-400/50 bg-sky-400/10 text-sky-300"
      : "border-slate-500/50 bg-slate-500/10 text-slate-200";
  return <span className={"rounded border px-2 py-0.5 font-mono text-sm font-semibold " + tone}>{digit}</span>;
}

function MiniMeter({
  label,
  value,
  threshold,
  tone,
}: {
  label: string;
  value: number;
  threshold: number;
  tone: "sky" | "emerald";
}): ReactElement {
  const pct = Math.max(0, Math.min(100, (value / Math.max(1, threshold)) * 100));
  const bar = tone === "sky" ? "bg-sky-400" : "bg-emerald-400";
  const text = value >= threshold ? (tone === "sky" ? "text-sky-300" : "text-emerald-300") : "text-slate-400";
  return (
    <div className="min-w-0">
      <div className="flex items-center justify-between gap-1 text-[8px]">
        <span className="truncate text-muted">{label}</span>
        <span className={"shrink-0 font-mono " + text}>
          {value}/{threshold}
        </span>
      </div>
      <div className="mt-0.5 h-1 overflow-hidden rounded-full bg-line">
        <div className={"h-full rounded-full " + bar} style={{ width: pct.toFixed(0) + "%" }} />
      </div>
    </div>
  );
}

function BurstBanner({ burst }: { burst: BurstView }): ReactElement {
  const stepLabel = "STEP " + burst.step + " OF " + burst.totalSteps;
  const moneyLabel = burst.step > 1 ? "HOUSE MONEY" : "BASE RISK";
  const activeTier = burst.tier ?? "40";
  return (
    <div className="rounded-lg border border-emerald-400/50 bg-emerald-400/10 p-2.5 sm:p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 break-words text-[10px] font-bold uppercase tracking-widest text-emerald-300">
          BURST LOCKED ON {burst.symbol} · {stepLabel} ({moneyLabel} ${burst.stepStake.toFixed(2)})
        </p>
        <span className="rounded-full border border-emerald-400/40 px-2 py-0.5 font-mono text-[10px] text-emerald-200">
          {tierTailShort(activeTier, burst.tail)} · est. ${burst.stepPayout.toFixed(2)}
        </span>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {burst.stepStates.map((state, index) => {
          const tone =
            state === "won"
              ? "border-emerald-400/60 bg-emerald-400/15 text-emerald-200"
              : state === "lost"
                ? "border-danger/60 bg-danger/15 text-danger"
                : state === "active"
                  ? "border-amber-400/60 bg-amber-400/15 text-amber-200 animate-pulse"
                  : "border-line bg-ink/60 text-muted";
          return (
            <span key={index} className="flex items-center gap-1.5">
              <span className={"rounded-full border px-2 py-0.5 text-[9px] font-semibold " + tone}>
                Step {index + 1} · {state === "won" ? "WIN" : state === "lost" ? "LOSS" : state === "active" ? "LIVE" : "PENDING"}
              </span>
              {index < burst.stepStates.length - 1 ? <span className="text-muted">→</span> : null}
            </span>
          );
        })}
      </div>
    </div>
  );
}

export default function MultiSymbolRadarGrid({
  cards,
  threshold,
  tier = "40",
  burst,
  busy,
  snipeDisabled,
  step2,
  onToggle,
  onSnipe,
}: Props): ReactElement {
  const overLabel = tierTailLabel(tier, "over");
  const underLabel = tierTailLabel(tier, "under");

  return (
    <section className="min-w-0 rounded-lg border border-line bg-panel p-2.5 sm:p-3" aria-label="Multi-symbol sniper radar">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold tracking-tight">Multi-Symbol Sniper Radar</h2>
          <p className="text-[10px] text-muted">
            Entropy-gated Step-1 scanner across 5 1HZ feeds · active tier:{" "}
            <span className="font-mono text-slate-200">{tier}%</span> ({overLabel} / {underLabel}).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="rounded-full border border-emerald-400/40 bg-emerald-400/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
            tier {tier}%
          </span>
          {step2?.hopping ? (
            <span
              className={
                "rounded-full border px-2 py-0.5 font-mono text-[10px] " +
                (step2.armed ? "border-emerald-400/60 bg-emerald-400/15 text-emerald-200 animate-pulse" : "border-line text-muted")
              }
            >
              {step2.armed ? "step 2 armed · hopping" : step2.mode === "adaptive_regime" ? "adaptive router" : "step 2 hopping"}
            </span>
          ) : null}
          <span className="rounded-full border border-line px-2 py-0.5 font-mono text-[10px] text-muted">trigger {threshold}t</span>
        </div>
      </div>
      {burst ? (
        <div className="mt-3">
          <BurstBanner burst={burst} />
        </div>
      ) : null}
      <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {cards.map((card) => {
          const firing = burst?.symbol === card.symbol;
          const overFiring = firing && burst?.tail === "over";
          const underFiring = firing && burst?.tail === "under";
          return (
            <article
              key={card.symbol}
              className={
                "min-w-0 rounded-lg border p-2.5 transition-colors " +
                (firing
                  ? "border-emerald-400/60 bg-emerald-400/5"
                  : card.enabled
                    ? "border-line bg-ink/50"
                    : "border-line/60 bg-ink/20 opacity-60")
              }
            >
              <div className="flex items-start justify-between gap-2">
                <label className="flex min-w-0 items-center gap-1.5 text-[11px] font-semibold text-slate-200">
                  <input
                    type="checkbox"
                    checked={card.enabled}
                    disabled={busy || firing}
                    onChange={() => onToggle(card.symbol)}
                    aria-label={"Enable " + card.symbol + " in radar"}
                  />
                  <span className="truncate font-mono">{card.symbol}</span>
                </label>
                <DigitBadge digit={card.quote === null ? null : card.digit} tier={tier} />
              </div>
              <div className="mt-1 flex items-baseline justify-between gap-2">
                <p className="min-w-0 truncate text-[9px] text-muted">{card.name}</p>
                <p className="shrink-0 font-mono text-sm text-slate-100">{card.quote === null ? "-" : card.quote.toFixed(card.decimals)}</p>
              </div>
              <div className="mt-2 space-y-2">
                <DroughtBar label={overLabel} value={card.high} threshold={threshold} firing={overFiring} unavailable={!card.overAvailable} />
                <DroughtBar label={underLabel} value={card.low} threshold={threshold} firing={underFiring} unavailable={!card.underAvailable} />
              </div>
              {step2?.mode === "adaptive_regime" ? (
                <div className="mt-2 rounded border border-line/70 bg-ink/40 p-1.5">
                  <div className="flex items-center justify-between gap-1 text-[8px]">
                    <span className="truncate font-mono text-muted">
                      H:{(card.entropy ?? 3.2).toFixed(2)}b {card.cleanDispersion === false ? "· sticky" : "· clean"}
                    </span>
                    <span
                      className={
                        "shrink-0 rounded px-1.5 py-0.5 font-mono font-semibold " +
                        (card.momentumReady ? "bg-amber-400/15 text-amber-300" : "bg-emerald-400/10 text-emerald-300")
                      }
                    >
                      {card.momentumReady
                        ? "MOMENTUM " + (card.impulseRatio ?? 0).toFixed(2) + "x"
                        : "FUNNEL · CUSHION (" + card.centerDrought + "t)"}
                    </span>
                  </div>
                </div>
              ) : step2?.hopping ? (
                <div className="mt-2 rounded border border-line/70 bg-ink/40 p-1.5">
                  <p className="text-[8px] font-bold uppercase tracking-widest text-muted">
                    Step-2 watch{step2.armed ? " · live" : ""}
                  </p>
                  <div className="mt-1">
                    {step2.mode === "paroli_cushion" ? (
                      <MiniMeter label="Center drought (no 4/5)" value={card.centerDrought} threshold={step2.centerThreshold} tone="emerald" />
                    ) : step2.mode === "classic_tail" ? (
                      <MiniMeter label="Tail drought" value={Math.max(card.high, card.low)} threshold={threshold} tone="emerald" />
                    ) : (
                      <div className="space-y-1">
                        <MiniMeter label="Low 0-4 -> Over 4" value={card.lowStreak} threshold={step2.clusterThreshold} tone="sky" />
                        <MiniMeter label="High 5-9 -> Under 5" value={card.highStreak} threshold={step2.clusterThreshold} tone="emerald" />
                      </div>
                    )}
                  </div>
                </div>
              ) : null}
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-[9px] text-muted">
                  {card.error
                    ? card.error
                    : !card.ready
                      ? "seeding 50 ticks..."
                      : card.shared
                        ? "shared stream"
                        : !card.overAvailable && !card.underAvailable
                          ? "no digit tails offered"
                          : "live stream"}
                </span>
                <button
                  type="button"
                  onClick={() => onSnipe(card.symbol)}
                  disabled={snipeDisabled || !card.enabled || !card.ready || !card.quote || (!card.overAvailable && !card.underAvailable)}
                  className="shrink-0 rounded border border-accent/40 px-2 py-1 text-[9px] font-semibold text-accent hover:bg-accent/10 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Snipe
                </button>
              </div>
            </article>
          );
        })}
      </div>
      {cards.length === 0 ? <p className="mt-3 text-xs text-muted">Connect to Deriv to open the radar pool.</p> : null}
    </section>
  );
}
