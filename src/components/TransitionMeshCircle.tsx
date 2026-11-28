import { useEffect, useId, useState } from "react";
import type { ReactElement } from "react";
import type {
  DigitCellRole,
  DigitDroughtProfile,
  MeshArchitecturePlan,
  MeshWindow,
} from "@/utils/transitionMeshMath";
import { nodeTone } from "@/utils/transitionMeshMath";

/* -------------------------------------------------------------------------- */
/* Live 10-Digit Coverage Matrix & Payoff Geometry Visualizer (Mobile-First)  */
/* -------------------------------------------------------------------------- */

interface CoverageProps {
  symbol: string;
  spotText: string;
  profile: DigitDroughtProfile;
  plan: MeshArchitecturePlan;
  droughtThreshold: number;
  activeStageLabel: string | null;
}

const ROLE_STYLES: Record<
  DigitCellRole,
  { card: string; badge: string; badgeText: string; payoffTone: string }
> = {
  match_plus_shield: {
    card: "border-emerald-400 bg-emerald-400/15 shadow-[0_0_16px_rgba(52,211,153,0.18)]",
    badge: "bg-emerald-400 text-slate-950",
    badgeText: "MATCH+SHIELD",
    payoffTone: "text-emerald-300 font-bold",
  },
  match_only: {
    card: "border-emerald-400/80 bg-emerald-400/10 shadow-[0_0_12px_rgba(52,211,153,0.14)]",
    badge: "bg-emerald-400/90 text-slate-950",
    badgeText: "SNIPER 9.1×",
    payoffTone: "text-emerald-300 font-bold",
  },
  shield_only: {
    card: "border-sky-400/60 bg-sky-400/10",
    badge: "bg-sky-400/25 text-sky-200 border border-sky-400/40",
    badgeText: "CUSHION",
    payoffTone: "text-sky-200 font-semibold",
  },
  step1_door: {
    card: "border-amber-400/50 bg-amber-400/[0.07]",
    badge: "bg-amber-400/20 text-amber-200 border border-amber-400/40",
    badgeText: "S1 DOOR",
    payoffTone: "text-amber-200",
  },
  uncovered: {
    card: "border-line bg-ink/50 opacity-75",
    badge: "bg-slate-800/80 text-muted",
    badgeText: "EXPOSED",
    payoffTone: "text-muted",
  },
};

export function DigitCoverageMatrix({
  symbol,
  spotText,
  profile,
  plan,
  droughtThreshold,
  activeStageLabel,
}: CoverageProps): ReactElement {
  return (
    <section className="min-w-0 rounded-lg border border-line bg-panel/70 p-2.5 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <h2 className="text-sm font-semibold tracking-tight text-slate-100">
              Live 10-Digit Coverage &amp; Payoff Matrix
            </h2>
            <span className="rounded border border-emerald-400/40 bg-emerald-400/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-200">
              {symbol} · {spotText}
            </span>
            {activeStageLabel ? (
              <span className="rounded border border-amber-400/50 bg-amber-400/15 px-2 py-0.5 font-mono text-[9px] font-bold text-amber-200">
                {activeStageLabel}
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 text-[10px] text-muted">
            {plan.isTwoStep
              ? "Two-stage house-money projection: Step 1 opens the door on $" +
                plan.principalAtRisk.toFixed(2) +
                " risk; tile payoffs show climax Step-2 net P&L."
              : "Single-tick atomic mesh: highlights active DIGITMATCH sniper nodes vs. low-vig cushion coverage."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-[9px] font-mono">
          <span className="rounded border border-emerald-400/40 bg-emerald-400/10 px-2 py-0.5 text-emerald-200">
            SNIPER: {plan.sniperDigits.map((d) => "[" + d + "]").join(" ")}
          </span>
          {plan.shieldDigits.length > 0 ? (
            <span className="rounded border border-sky-400/40 bg-sky-400/10 px-2 py-0.5 text-sky-200">
              SHIELD: {plan.shieldDigits.length}/10 digits
            </span>
          ) : null}
        </div>
      </div>

      {/* 5x2 mobile grid (360px-430px safe, zero horizontal overflow) -> 10x1 desktop grid */}
      <div className="mt-3 grid grid-cols-5 gap-1.5 sm:grid-cols-10 sm:gap-2">
        {Array.from({ length: 10 }, (_, digit) => {
          const role = plan.digitRoles[digit] ?? "uncovered";
          const style = ROLE_STYLES[role];
          const drought = profile.droughts[digit] ?? 0;
          const count = profile.counts[digit] ?? 0;
          const netPayoff = plan.digitNetPayoffs[digit] ?? 0;
          const isLastTick = profile.lastDigit === digit;
          const hotDrought = drought >= droughtThreshold && droughtThreshold > 0;

          return (
            <div
              key={digit}
              className={
                "relative flex min-w-0 flex-col justify-between rounded-md border p-1.5 transition sm:p-2 " +
                style.card +
                (isLastTick ? " ring-2 ring-white/80" : "")
              }
            >
              <div className="flex items-center justify-between gap-1">
                <span className="font-mono text-base font-bold leading-none text-slate-100 sm:text-lg">
                  {digit}
                </span>
                <span
                  className={
                    "rounded px-1 py-0.5 font-mono text-[8px] leading-none " +
                    (hotDrought ? "bg-amber-400/25 font-bold text-amber-200" : "bg-black/30 text-slate-300")
                  }
                  title="Ticks since last appearance"
                >
                  {drought}t
                </span>
              </div>

              <div className="mt-1.5">
                <span
                  className={
                    "block truncate rounded px-1 py-0.5 text-center text-[7px] font-bold tracking-tight " +
                    style.badge
                  }
                >
                  {style.badgeText}
                </span>
              </div>

              <div className="mt-1.5 flex items-baseline justify-between border-t border-white/10 pt-1 font-mono">
                <span className="text-[8px] text-muted">{count}×</span>
                <span className={"text-[9px] " + style.payoffTone}>
                  {(netPayoff >= 0 ? "+$" : "-$") + Math.abs(netPayoff).toFixed(2)}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Pre-Fire Payoff & Vig Verification Strip */}
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
        <div className="min-w-0 rounded border border-line bg-ink/60 px-2.5 py-1.5">
          <p className="truncate text-[8px] uppercase tracking-widest text-muted">Principal at Risk</p>
          <p className="mt-0.5 font-mono text-xs font-semibold text-slate-100">
            ${plan.principalAtRisk.toFixed(2)}
            {plan.isTwoStep ? " (1-Unit Cap)" : ""}
          </p>
        </div>

        <div className="min-w-0 rounded border border-emerald-400/35 bg-emerald-400/[0.06] px-2.5 py-1.5">
          <p className="truncate text-[8px] uppercase tracking-widest text-emerald-300">
            9.09× Jackpot ({plan.jackpotProbPct.toFixed(0)}%)
          </p>
          <p className="mt-0.5 font-mono text-xs font-bold text-emerald-200">
            +${plan.projectedJackpotNet.toFixed(2)} net
          </p>
        </div>

        <div className="min-w-0 rounded border border-sky-400/35 bg-sky-400/[0.06] px-2.5 py-1.5">
          <p className="truncate text-[8px] uppercase tracking-widest text-sky-300">
            Cushion / Skim ({plan.cushionSaveProbPct.toFixed(0)}%)
          </p>
          <p className="mt-0.5 font-mono text-xs font-semibold text-sky-200">
            {(plan.projectedCushionNet >= 0 ? "+$" : "-$") + Math.abs(plan.projectedCushionNet).toFixed(2)} net
          </p>
        </div>

        <div className="min-w-0 rounded border border-line bg-ink/60 px-2.5 py-1.5">
          <p className="truncate text-[8px] uppercase tracking-widest text-muted">Protected / Hit %</p>
          <p className="mt-0.5 font-mono text-xs font-semibold text-slate-100">
            {plan.combinedProtectedPct.toFixed(1)}%
          </p>
        </div>

        <div className="col-span-2 min-w-0 rounded border border-line bg-ink/60 px-2.5 py-1.5 sm:col-span-1">
          <p className="truncate text-[8px] uppercase tracking-widest text-muted">Blended House Vig</p>
          <p className="mt-0.5 font-mono text-xs font-semibold text-emerald-300">
            {plan.blendedVigPct.toFixed(2)}%{" "}
            <span className="text-[9px] font-normal text-muted">(vs 9.14%)</span>
          </p>
        </div>
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* Legacy Default Export Preserved                                            */
/* -------------------------------------------------------------------------- */

interface Props {
  label: string;
  mesh: MeshWindow;
  center: number;
  disabled?: boolean;
  onLookbackChange: (value: number) => void;
}

interface Palette {
  fill: string;
  stroke: string;
  text: string;
}

const TONES: Record<string, Palette> = {
  hot: { fill: "#34d399", stroke: "#6ee7b7", text: "#052e16" },
  runner: { fill: "#60a5fa", stroke: "#93c5fd", text: "#082f49" },
  cold: { fill: "#fb7185", stroke: "#fda4af", text: "#4c0519" },
  mid: { fill: "#0f1a24", stroke: "#334155", text: "#cbd5e1" },
};

const SIZE = 320;
const CX = SIZE / 2;
const CY = SIZE / 2;
const RING = 116;
const NODE = 24;

function nodePosition(digit: number): { x: number; y: number } {
  const angle = (-90 + digit * 36) * (Math.PI / 180);
  return { x: CX + RING * Math.cos(angle), y: CY + RING * Math.sin(angle) };
}

export default function TransitionMeshCircle({
  label,
  mesh,
  center,
  disabled,
  onLookbackChange,
}: Props): ReactElement {
  const uid = useId().replace(/:/g, "");
  const [draft, setDraft] = useState(String(mesh.lookback));
  useEffect(() => setDraft(String(mesh.lookback)), [mesh.lookback]);
  const commitLookback = () => {
    const value = Number(draft);
    if (Number.isFinite(value)) {
      const next = Math.min(300, Math.max(20, Math.round(value)));
      setDraft(String(next));
      onLookbackChange(next);
    } else {
      setDraft(String(mesh.lookback));
    }
  };
  const markerId = "mesh-arrow-" + uid;
  const positions = Array.from({ length: 10 }, (_unused, digit) => nodePosition(digit));
  const maxOutgoing = Math.max(1, ...(mesh.transitions[center] ?? [1]));

  return (
    <article className="rounded border border-line bg-panel p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-semibold uppercase tracking-widest text-muted">{label}</h3>
        <input
          type="number"
          min={20}
          max={300}
          value={draft}
          disabled={disabled}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitLookback}
          className="w-16 rounded border border-line bg-ink px-1.5 py-1 font-mono text-[11px] text-slate-100"
        />
      </div>
      <svg viewBox={"0 0 " + SIZE + " " + SIZE} className="h-auto w-full" aria-label={label}>
        <defs>
          <marker id={markerId} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M 0 0 L 8 4 L 0 8 z" fill="#4ade80" />
          </marker>
        </defs>
        <circle cx={CX} cy={CY} r={RING - NODE - 6} fill="#0b141d" stroke="#1f2d3a" />
        {positions.map((pos, digit) => {
          const palette = TONES[nodeTone(mesh, digit)];
          const count = (mesh.transitions[center] ?? [])[digit] ?? 0;
          const sw = count > 0 ? 1 + (count / maxOutgoing) * 2 : 0;
          return (
            <g key={digit}>
              {sw > 0 && center >= 0 && center !== digit ? (
                <line
                  x1={positions[center].x}
                  y1={positions[center].y}
                  x2={pos.x}
                  y2={pos.y}
                  stroke="#4ade80"
                  strokeWidth={sw}
                  markerEnd={"url(#" + markerId + ")"}
                />
              ) : null}
              <circle cx={pos.x} cy={pos.y} r={NODE} fill={palette.fill} stroke={palette.stroke} />
              <text x={pos.x} y={pos.y + 4} textAnchor="middle" fontSize="13" fontWeight="700" fill={palette.text}>
                {digit}
              </text>
            </g>
          );
        })}
      </svg>
    </article>
  );
}
