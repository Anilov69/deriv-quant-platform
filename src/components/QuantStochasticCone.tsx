import { useEffect, useMemo, useRef } from "react";
import type { ReactElement } from "react";
import {
  QUANT_MERTON_JUMP_SIGMA_MULT,
  QUANT_MERTON_LAMBDA_PER_SEC,
  clamp,
  computeQuantGreeks,
  formatQuantDuration,
  mertonJumpHazard,
} from "@/utils/quantEngineMath";
import type { QuantContractKind, QuantDurationUnit, QuantFamily } from "@/utils/quantEngineMath";

export interface StochasticConeInput {
  symbol: string;
  family?: QuantFamily;
  contract: QuantContractKind;
  hlBarrier?: boolean;
  growthRate?: number | null;
  direction: -1 | 0 | 1;
  duration: number;
  unit: QuantDurationUnit;
  spot: number;
  entrySpot: number;
  barrierOffset: number;
  barrier: string | null;
  barrier2: string | null;
  pipSize: number;
  sigmaRealized: number;
  sigmaImplied: number | null;
  jumpHazardPct?: number | null;
  remainingTicks: number;
  payout: number;
  buyPrice: number;
  evPct: number | null;
  evPerSec: number | null;
  isLivePosition: boolean;
  recentSpots: readonly number[];
  bidTrajectory: readonly number[];
}

interface Props {
  target: StochasticConeInput | null;
  currency: string;
}

const MC_PATHS = 420;
const DRAWN_PATHS = 84;

function createSeededRng(seed: number): () => number {
  let state = (seed >>> 0) || 0x9e3779b9;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) + 0.5) / 4294967296;
  };
}

function boxMuller(rng: () => number): number {
  const u1 = Math.max(1e-9, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

export default function QuantStochasticCone({ target, currency }: Props): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const targetRef = useRef<StochasticConeInput | null>(target);
  targetRef.current = target;

  const greeks = useMemo(() => {
    if (!target || target.spot <= 0) return null;
    return computeQuantGreeks({
      kind: target.contract,
      spot: target.spot,
      entrySpot: target.entrySpot,
      barrierOffset: target.barrierOffset,
      direction: target.direction,
      sigmaRealized: target.sigmaRealized,
      sigmaImplied: target.sigmaImplied,
      remainingTicks: target.remainingTicks,
      payout: target.payout,
      pipSize: target.pipSize,
    });
  }, [target]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof window === "undefined") return;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext("2d");
    } catch {
      ctx = null;
    }
    if (!ctx) return;

    let rafId = 0;
    let phaseTick = 0;

    const draw = () => {
      const snap = targetRef.current;
      const rect = canvas.getBoundingClientRect();
      const cssW = Math.max(280, Math.floor(rect.width || 360));
      const cssH = Math.min(230, Math.max(185, Math.floor(rect.height || 210)));
      const dpr = Math.min(2.5, window.devicePixelRatio || 1);
      if (canvas.width !== Math.floor(cssW * dpr) || canvas.height !== Math.floor(cssH * dpr)) {
        canvas.width = Math.floor(cssW * dpr);
        canvas.height = Math.floor(cssH * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);

      // Subtle institutional dark background grid
      ctx.fillStyle = "rgba(8, 12, 20, 0.92)";
      ctx.fillRect(0, 0, cssW, cssH);

      const padL = 10;
      const padR = 56;
      const padT = 14;
      const padB = 20;
      const plotW = Math.max(120, cssW - padL - padR);
      const plotH = Math.max(100, cssH - padT - padB);

      ctx.strokeStyle = "rgba(148, 163, 184, 0.09)";
      ctx.lineWidth = 1;
      for (let g = 0; g <= 4; g += 1) {
        const gy = padT + (plotH * g) / 4;
        ctx.beginPath();
        ctx.moveTo(padL, gy);
        ctx.lineTo(padL + plotW, gy);
        ctx.stroke();
      }

      if (!snap || snap.spot <= 0) {
        ctx.fillStyle = "rgba(148, 163, 184, 0.75)";
        ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.textAlign = "center";
        ctx.fillText("Connect Deriv or select a live market row to project 420 Monte Carlo paths", cssW / 2, cssH / 2);
        return;
      }

      phaseTick += 1;
      const steps = Math.min(30, Math.max(5, Math.round(snap.remainingTicks)));
      const sigma = Math.max(snap.pipSize, snap.sigmaRealized);
      const maxEnvelope = Math.max(sigma * Math.sqrt(steps) * 3.25, snap.barrierOffset * 1.45, sigma * 4);
      const centerPrice = snap.isLivePosition ? 0.5 * (snap.spot + snap.entrySpot) : snap.spot;
      const yMax = centerPrice + maxEnvelope;
      const yMin = centerPrice - maxEnvelope;
      const ySpan = Math.max(snap.pipSize * 4, yMax - yMin);

      const histCount = Math.min(20, snap.recentSpots.length);
      const histFrac = histCount >= 2 ? 0.26 : 0;
      const xOrigin = padL + plotW * histFrac;
      const coneW = plotW * (1 - histFrac);

      const toY = (price: number): number => padT + ((yMax - price) / ySpan) * plotH;
      const toConeX = (stepIdx: number): number => xOrigin + (stepIdx / steps) * coneW;

      // Analytical +-1sigma, +-2sigma, +-3sigma fan bands
      const bands: Array<{ mult: number; fill: string }> = [
        { mult: 3, fill: "rgba(56, 189, 248, 0.05)" },
        { mult: 2, fill: "rgba(56, 189, 248, 0.09)" },
        { mult: 1, fill: "rgba(16, 185, 129, 0.14)" },
      ];
      for (const band of bands) {
        ctx.fillStyle = band.fill;
        ctx.beginPath();
        for (let s = 0; s <= steps; s += 1) {
          const spread = band.mult * sigma * Math.sqrt(s);
          const x = toConeX(s);
          const y = toY(snap.spot + spread);
          if (s === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        for (let s = steps; s >= 0; s -= 1) {
          const spread = band.mult * sigma * Math.sqrt(s);
          ctx.lineTo(toConeX(s), toY(snap.spot - spread));
        }
        ctx.closePath();
        ctx.fill();
      }

      // Compute 420 Monte Carlo paths (with Merton Poisson jump shocks on JD10-JD100)
      const isJumpMarket = snap.family === "jump" || snap.symbol.startsWith("JD");
      const upperBarrier =
        snap.contract === "RANGE" ||
        snap.contract === "UPORDOWN" ||
        snap.contract === "EXPIRYRANGE" ||
        snap.contract === "EXPIRYMISS" ||
        snap.contract === "ACCU"
          ? snap.entrySpot + (snap.barrierOffset > 0 ? snap.barrierOffset : sigma * 2.2)
          : snap.contract === "NOTOUCH" || snap.contract === "ONETOUCH"
            ? snap.barrier?.startsWith("-")
              ? null
              : snap.entrySpot + snap.barrierOffset
            : snap.contract === "PUT" && snap.hlBarrier && snap.barrierOffset > 0
              ? snap.entrySpot + snap.barrierOffset
              : null;
      const lowerBarrier =
        snap.contract === "RANGE" ||
        snap.contract === "UPORDOWN" ||
        snap.contract === "EXPIRYRANGE" ||
        snap.contract === "EXPIRYMISS" ||
        snap.contract === "ACCU"
          ? snap.entrySpot - (snap.barrierOffset > 0 ? snap.barrierOffset : sigma * 2.2)
          : snap.contract === "NOTOUCH" || snap.contract === "ONETOUCH"
            ? snap.barrier?.startsWith("-")
              ? snap.entrySpot - snap.barrierOffset
              : null
            : snap.contract === "CALL" && snap.hlBarrier && snap.barrierOffset > 0
              ? snap.entrySpot - snap.barrierOffset
              : null;

      const rng = createSeededRng(Math.floor(snap.spot * 1000) + Math.floor(phaseTick / 3) * 7919);
      let mcWins = 0;
      const stride = Math.max(1, Math.floor(MC_PATHS / DRAWN_PATHS));

      for (let p = 0; p < MC_PATHS; p += 1) {
        let sPrice = snap.spot;
        let touched = false;
        const shouldDraw = p % stride === 0;
        const pts: Array<[number, number]> = shouldDraw ? [[xOrigin, clamp(toY(sPrice), padT, padT + plotH)]] : [];
        for (let step = 1; step <= steps; step += 1) {
          let shock = sigma * boxMuller(rng);
          if (isJumpMarket && rng() < QUANT_MERTON_LAMBDA_PER_SEC) {
            const jSign = rng() < 0.5 ? -1 : 1;
            shock += jSign * sigma * QUANT_MERTON_JUMP_SIGMA_MULT * (0.75 + 0.5 * rng());
          }
          sPrice += shock;
          if (upperBarrier !== null && sPrice >= upperBarrier) touched = true;
          if (lowerBarrier !== null && sPrice <= lowerBarrier) touched = true;
          if (shouldDraw) pts.push([toConeX(step), clamp(toY(sPrice), padT, padT + plotH)]);
        }
        const won =
          snap.contract === "NOTOUCH" || snap.contract === "RANGE" || snap.contract === "ACCU"
            ? !touched
            : snap.contract === "ONETOUCH" || snap.contract === "UPORDOWN"
              ? touched
              : snap.contract === "EXPIRYRANGE"
                ? (upperBarrier === null || sPrice < upperBarrier) && (lowerBarrier === null || sPrice > lowerBarrier)
                : snap.contract === "EXPIRYMISS"
                  ? (upperBarrier !== null && sPrice >= upperBarrier) || (lowerBarrier !== null && sPrice <= lowerBarrier)
                  : snap.contract === "CALL" && snap.hlBarrier && lowerBarrier !== null
                    ? sPrice > lowerBarrier
                    : snap.contract === "PUT" && snap.hlBarrier && upperBarrier !== null
                      ? sPrice < upperBarrier
                      : snap.direction >= 0
                        ? sPrice > snap.entrySpot
                        : sPrice < snap.entrySpot;
        if (won) mcWins += 1;

        if (shouldDraw && pts.length > 1) {
          ctx.strokeStyle = won ? "rgba(52, 211, 153, 0.16)" : "rgba(244, 63, 94, 0.14)";
          ctx.lineWidth = 0.85;
          ctx.beginPath();
          ctx.moveTo(pts[0][0], pts[0][1]);
          for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i][0], pts[i][1]);
          ctx.stroke();
        }
      }

      // Historical trailing spot path up to t=0
      if (histCount >= 2) {
        const tail = snap.recentSpots.slice(-histCount);
        ctx.strokeStyle = "rgba(226, 232, 240, 0.88)";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        tail.forEach((p, idx) => {
          const x = padL + (idx / (tail.length - 1)) * (xOrigin - padL);
          const y = toY(p);
          if (idx === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
      }

      // Vertical origin divider at t=0
      ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(xOrigin, padT);
      ctx.lineTo(xOrigin, padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);

      // Active Barrier / Knock-Out / Knock-In horizontal lines
      const drawBarrierLine = (level: number, label: string, color: string) => {
        const by = clamp(toY(level), padT + 2, padT + plotH - 2);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.4;
        ctx.setLineDash([5, 3]);
        ctx.beginPath();
        ctx.moveTo(padL, by);
        ctx.lineTo(padL + plotW, by);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = color;
        ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.textAlign = "left";
        ctx.fillText(label, padL + plotW + 4, by + 3);
      };

      const isKnockOut =
        snap.contract === "NOTOUCH" ||
        snap.contract === "RANGE" ||
        snap.contract === "EXPIRYRANGE" ||
        snap.contract === "ACCU" ||
        Boolean(snap.hlBarrier);
      const barrierColor = isKnockOut ? "rgba(251, 113, 133, 0.92)" : "rgba(232, 121, 249, 0.95)";
      const decimals = Math.max(2, Math.min(4, Math.ceil(-Math.log10(snap.pipSize || 0.01))));

      if (upperBarrier !== null) {
        drawBarrierLine(upperBarrier, (isKnockOut ? "KO " : "TP ") + upperBarrier.toFixed(decimals), barrierColor);
      }
      if (lowerBarrier !== null) {
        drawBarrierLine(lowerBarrier, (isKnockOut ? "KO " : "TP ") + lowerBarrier.toFixed(decimals), barrierColor);
      }

      // Live Mark-to-Market Sell Bid Trajectory overlay (mini normalized ribbon at bottom when contract open)
      if (snap.isLivePosition && snap.bidTrajectory.length >= 2 && snap.payout > 0) {
        ctx.strokeStyle = "rgba(250, 204, 21, 0.95)";
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        snap.bidTrajectory.forEach((bid, idx) => {
          const bx = xOrigin + (idx / Math.max(1, snap.bidTrajectory.length - 1)) * coneW * 0.65;
          const norm = clamp(bid / snap.payout, 0, 1);
          const by = padT + plotH - norm * (plotH * 0.42);
          if (idx === 0) ctx.moveTo(bx, by);
          else ctx.lineTo(bx, by);
        });
        ctx.stroke();
      }

      // Current spot beacon
      const spotY = clamp(toY(snap.spot), padT + 3, padT + plotH - 3);
      ctx.fillStyle = "rgba(52, 211, 153, 1)";
      ctx.beginPath();
      ctx.arc(xOrigin, spotY, 3.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(226, 232, 240, 0.95)";
      ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "left";
      ctx.fillText(snap.spot.toFixed(decimals), padL + plotW + 4, spotY + 3);

      // Header HUD inside canvas
      const mcRate = ((mcWins / MC_PATHS) * 100).toFixed(1);
      ctx.fillStyle = "rgba(226, 232, 240, 0.9)";
      ctx.font = "bold 9px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "left";
      ctx.fillText(
        snap.symbol +
          " · " +
          snap.contract +
          " (" +
          formatQuantDuration(snap.duration, snap.unit) +
          ") · MC Win " +
          mcRate +
          "% (" +
          MC_PATHS +
          " paths)",
        padL + 4,
        padT + 9,
      );

      ctx.fillStyle = "rgba(148, 163, 184, 0.78)";
      ctx.font = "8px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillText("±1σ / ±2σ / ±3σ density cone", padL + 4, cssH - 6);
      ctx.textAlign = "right";
      ctx.fillText("T = " + steps + (snap.unit === "t" ? " ticks" : "s eq."), padL + plotW, cssH - 6);
    };

    const loop = () => {
      draw();
      rafId = window.requestAnimationFrame(loop);
    };
    rafId = window.requestAnimationFrame(loop);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  return (
    <section className="min-w-0 rounded-lg border border-line bg-panel/60">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <h2 className="text-sm font-semibold tracking-tight text-slate-100">
              Stochastic Probability Cone &amp; Discrete Greeks
            </h2>
            {target ? (
              <span className="rounded border border-emerald-400/40 bg-emerald-400/10 px-1.5 py-0.5 font-mono text-[8px] font-semibold text-emerald-200">
                {target.isLivePosition ? "LIVE MTM CONE" : "ARMED PREVIEW"} · {target.symbol}
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 text-[10px] text-muted">
            60fps 420-path Monte Carlo fan + analytical ±1σ/±2σ/±3σ density envelopes, barrier boundaries, and discrete sensitivities.
          </p>
        </div>
        {target ? (
          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[9px]">
            <span className="rounded border border-line bg-ink px-2 py-0.5 text-slate-200">
              {target.family === "jump" || target.symbol.startsWith("JD") ? "σ_diff " : "σ_real "}
              {target.sigmaRealized.toFixed(4)}
            </span>
            <span className="rounded border border-line bg-ink px-2 py-0.5 text-sky-300">
              σ<sub>imp</sub> {target.sigmaImplied !== null ? target.sigmaImplied.toFixed(4) : "pending"}
            </span>
            {target.family === "jump" || target.symbol.startsWith("JD") ? (
              <span className="rounded border border-amber-400/40 bg-amber-400/10 px-2 py-0.5 text-amber-200">
                λT {(target.jumpHazardPct ?? mertonJumpHazard(target.remainingTicks) * 100).toFixed(2)}%
              </span>
            ) : null}
            {target.evPerSec !== null ? (
              <span
                className={
                  "rounded border px-2 py-0.5 font-semibold " +
                  (target.evPerSec >= 0
                    ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-200"
                    : "border-danger/40 bg-danger/10 text-danger")
                }
              >
                EV/E[τ] {(target.evPerSec >= 0 ? "+" : "") + target.evPerSec.toFixed(2)}%/s
              </span>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="p-2.5 sm:p-3">
        <div className="w-full overflow-hidden rounded border border-line bg-ink">
          <canvas
            ref={canvasRef}
            className="block h-[205px] max-h-[230px] w-full"
            aria-label="Stochastic probability cone and barrier trajectory"
          />
        </div>

        <div className="mt-2.5 grid grid-cols-2 gap-1.5 sm:grid-cols-5">
          <div className="min-w-0 rounded border border-line bg-ink/50 px-2 py-1.5">
            <p className="truncate text-[8px] uppercase tracking-widest text-muted">Delta (Δ / 1σ)</p>
            <p className="mt-0.5 truncate font-mono text-[11px] text-slate-100">
              {greeks ? (greeks.delta >= 0 ? "+" : "") + greeks.delta.toFixed(4) + " " + currency : "—"}
            </p>
          </div>
          <div className="min-w-0 rounded border border-line bg-ink/50 px-2 py-1.5">
            <p className="truncate text-[8px] uppercase tracking-widest text-muted">Gamma (Γ / 1σ²)</p>
            <p className="mt-0.5 truncate font-mono text-[11px] text-sky-300">
              {greeks ? (greeks.gamma >= 0 ? "+" : "") + greeks.gamma.toFixed(4) : "—"}
            </p>
          </div>
          <div className="min-w-0 rounded border border-line bg-ink/50 px-2 py-1.5">
            <p className="truncate text-[8px] uppercase tracking-widest text-muted">Theta / tick (Θ/t)</p>
            <p
              className={
                "mt-0.5 truncate font-mono text-[11px] " +
                (greeks && greeks.thetaPerTick >= 0 ? "text-emerald-300" : "text-amber-300")
              }
            >
              {greeks ? (greeks.thetaPerTick >= 0 ? "+" : "") + greeks.thetaPerTick.toFixed(4) : "—"}
            </p>
          </div>
          <div className="min-w-0 rounded border border-line bg-ink/50 px-2 py-1.5">
            <p className="truncate text-[8px] uppercase tracking-widest text-muted">Vega (+1% σ)</p>
            <p
              className={
                "mt-0.5 truncate font-mono text-[11px] " +
                (greeks && greeks.vega >= 0 ? "text-fuchsia-300" : "text-emerald-300")
              }
            >
              {greeks ? (greeks.vega >= 0 ? "+" : "") + greeks.vega.toFixed(4) : "—"}
            </p>
          </div>
          <div className="col-span-2 min-w-0 rounded border border-line bg-ink/50 px-2 py-1.5 sm:col-span-1">
            <p className="truncate text-[8px] uppercase tracking-widest text-muted">Barrier Dist (|b|/σ√T)</p>
            <p className="mt-0.5 truncate font-mono text-[11px] text-slate-100">
              {greeks ? greeks.barrierSigmaDist.toFixed(2) + " σ" : "—"}
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
