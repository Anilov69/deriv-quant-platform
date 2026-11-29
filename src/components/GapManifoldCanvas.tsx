import { useEffect, useRef } from "react";
import type { ReactElement } from "react";
import { BGK_CONTINUITY_BETA, clampGap, decimalsForPip } from "@/gap";
import type { GapArchetype, GapContractType, GapDurationUnit } from "@/gap";

export interface GapManifoldCanvasState {
  symbol: string;
  archetype: GapArchetype;
  contractType: GapContractType;
  spot: number;
  entrySpot: number;
  pipSize: number;
  barrierOffset: number;
  barrierSign: "+" | "-" | null;
  horizonSteps: number;
  duration: number;
  durationUnit: GapDurationUnit;
  sigmaImplied: number;
  sigmaRealized: number;
  pImplied: number;
  pPosterior: number;
  evPct: number;
  volGapPct: number;
  isLiveTicket: boolean;
  capturePct: number;
  harvestTargetPct: number;
  recentSpots: readonly number[];
}

interface Props {
  state: GapManifoldCanvasState | null;
}

function seededPrng(seed: number): () => number {
  let s = (seed >>> 0) || 0x9e3779b9;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) + 0.5) / 4294967296;
  };
}

function gaussianStep(rng: () => number): number {
  const u1 = Math.max(1e-9, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/**
 * 60fps HiDPI Stochastic Volatility-Cone & BGK Discrete Barrier Gap Visualizer.
 * Plots Deriv's Implied Volatility Cone (+/- 1.5*sigma_imp*sqrt(t)) against our
 * N_0=24 Bayesian-shrunk Realized/Bipower Cone (+/- 1.5*sigma_shrunk*sqrt(t)),
 * highlighting the shaded Arbitrage Gap Wedge, the Barrier Level, and the BGK
 * Discrete Continuity Moat (+0.5826*sigma).
 */
export default function GapManifoldCanvas({ state }: Props): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef<GapManifoldCanvasState | null>(state);
  stateRef.current = state;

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
    let frame = 0;

    const draw = () => {
      frame += 1;
      const snap = stateRef.current;
      const rect = canvas.getBoundingClientRect();
      const cssW = Math.max(290, Math.floor(rect.width || 360));
      const cssH = 216;
      const dpr = Math.min(2.5, window.devicePixelRatio || 1);

      if (canvas.width !== Math.floor(cssW * dpr) || canvas.height !== Math.floor(cssH * dpr)) {
        canvas.width = Math.floor(cssW * dpr);
        canvas.height = Math.floor(cssH * dpr);
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);

      // Deep terminal background
      ctx.fillStyle = "#060b14";
      ctx.fillRect(0, 0, cssW, cssH);

      const padL = 10;
      const padR = 58;
      const padT = 24;
      const padB = 22;
      const plotW = Math.max(140, cssW - padL - padR);
      const plotH = Math.max(110, cssH - padT - padB);

      // Subtle grid lines
      ctx.strokeStyle = "rgba(148, 163, 184, 0.08)";
      ctx.lineWidth = 1;
      for (let i = 0; i <= 4; i += 1) {
        const gy = padT + (plotH * i) / 4;
        ctx.beginPath();
        ctx.moveTo(padL, gy);
        ctx.lineTo(padL + plotW, gy);
        ctx.stroke();
      }

      if (!snap || snap.spot <= 0) {
        ctx.fillStyle = "rgba(148, 163, 184, 0.75)";
        ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillText("Warming 10-market Tri-Gap stochastic cones (~25 ticks)…", padL + 8, padT + plotH * 0.5);
        rafId = window.requestAnimationFrame(draw);
        return;
      }

      const anchorPrice = snap.isLiveTicket && snap.entrySpot > 0 ? snap.entrySpot : snap.spot;
      const steps = Math.max(5, snap.horizonSteps);
      const maxSigma = Math.max(snap.sigmaImplied, snap.sigmaRealized, snap.pipSize);
      const coneReach = maxSigma * Math.sqrt(steps) * 1.9;
      const halfSpan = Math.max(coneReach, snap.barrierOffset * 1.38, snap.pipSize * 30);

      const toY = (price: number): number => {
        const norm = (anchorPrice + halfSpan - price) / (2 * halfSpan);
        return padT + clampGap(norm, 0.02, 0.98) * plotH;
      };

      const splitX = padL + Math.floor(plotW * 0.34);
      const coneW = padL + plotW - splitX;

      // 1. Plot recent live tick tape on left 34%
      const tail = snap.recentSpots.slice(-26);
      if (tail.length >= 2) {
        ctx.strokeStyle = "rgba(56, 189, 248, 0.85)";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        tail.forEach((p, idx) => {
          const x = padL + (idx / (tail.length - 1)) * (splitX - padL);
          const y = toY(p);
          if (idx === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
      }

      // Vertical "NOW / ENTRY" divider
      ctx.strokeStyle = "rgba(148, 163, 184, 0.25)";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(splitX, padT);
      ctx.lineTo(splitX, padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);

      // 2. Plot Outer Implied Cone vs Inner Shrunk Realized Cone (1.5-sigma envelopes)
      const kEnvelope = 1.5;
      const segments = 24;

      // Fill Implied Cone (amber/rose)
      ctx.fillStyle = "rgba(251, 191, 36, 0.09)";
      ctx.beginPath();
      for (let i = 0; i <= segments; i += 1) {
        const frac = i / segments;
        const x = splitX + frac * coneW;
        const dy = kEnvelope * snap.sigmaImplied * Math.sqrt(frac * steps);
        const y = toY(anchorPrice + dy);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      for (let i = segments; i >= 0; i -= 1) {
        const frac = i / segments;
        const x = splitX + frac * coneW;
        const dy = kEnvelope * snap.sigmaImplied * Math.sqrt(frac * steps);
        ctx.lineTo(x, toY(anchorPrice - dy));
      }
      ctx.closePath();
      ctx.fill();

      // Fill Bayesian-Shrunk Realized Cone (emerald/cyan)
      ctx.fillStyle = "rgba(16, 185, 129, 0.14)";
      ctx.beginPath();
      for (let i = 0; i <= segments; i += 1) {
        const frac = i / segments;
        const x = splitX + frac * coneW;
        const dy = kEnvelope * snap.sigmaRealized * Math.sqrt(frac * steps);
        const y = toY(anchorPrice + dy);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      for (let i = segments; i >= 0; i -= 1) {
        const frac = i / segments;
        const x = splitX + frac * coneW;
        const dy = kEnvelope * snap.sigmaRealized * Math.sqrt(frac * steps);
        ctx.lineTo(x, toY(anchorPrice - dy));
      }
      ctx.closePath();
      ctx.fill();

      // Outline Implied Cone (amber dashed) and Realized Cone (emerald solid)
      for (const dir of [1, -1] as const) {
        ctx.strokeStyle = "rgba(251, 191, 36, 0.65)";
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        for (let i = 0; i <= segments; i += 1) {
          const frac = i / segments;
          const x = splitX + frac * coneW;
          const y = toY(anchorPrice + dir * kEnvelope * snap.sigmaImplied * Math.sqrt(frac * steps));
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.strokeStyle = "rgba(52, 211, 153, 0.9)";
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        for (let i = 0; i <= segments; i += 1) {
          const frac = i / segments;
          const x = splitX + frac * coneW;
          const y = toY(anchorPrice + dir * kEnvelope * snap.sigmaRealized * Math.sqrt(frac * steps));
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }

      // 3. Simulated discrete sample paths at 60fps shimmer
      const rng = seededPrng(Math.floor(frame / 3) + Math.round(anchorPrice * 100));
      ctx.lineWidth = 0.85;
      for (let p = 0; p < 18; p += 1) {
        let cur = anchorPrice;
        ctx.strokeStyle = p % 3 === 0 ? "rgba(52, 211, 153, 0.24)" : "rgba(148, 163, 184, 0.13)";
        ctx.beginPath();
        ctx.moveTo(splitX, toY(cur));
        const simSteps = Math.min(16, steps);
        const stepScale = Math.sqrt(steps / simSteps);
        for (let s = 1; s <= simSteps; s += 1) {
          cur += gaussianStep(rng) * snap.sigmaRealized * stepScale;
          ctx.lineTo(splitX + (s / simSteps) * coneW, toY(cur));
        }
        ctx.stroke();
      }

      // 4. Active Barrier + BGK Discrete Continuity Moat (+0.5826 * sigma)
      const dec = decimalsForPip(snap.pipSize);
      if (snap.barrierOffset > 0 && snap.barrierSign !== null) {
        const signMul = snap.barrierSign === "+" ? 1 : -1;
        const barrierLevel = anchorPrice + signMul * snap.barrierOffset;
        const bgkLevel = barrierLevel + signMul * BGK_CONTINUITY_BETA * snap.sigmaRealized;
        const yBar = toY(barrierLevel);
        const yBgk = toY(bgkLevel);

        // Shade BGK discrete monitoring moat
        ctx.fillStyle = "rgba(56, 189, 248, 0.14)";
        ctx.fillRect(splitX, Math.min(yBar, yBgk), coneW, Math.max(2, Math.abs(yBgk - yBar)));

        ctx.strokeStyle = snap.contractType === "ONETOUCH" ? "#38bdf8" : "#f43f5e";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(splitX, yBar);
        ctx.lineTo(padL + plotW, yBar);
        ctx.stroke();

        ctx.fillStyle = snap.contractType === "ONETOUCH" ? "#7dd3fc" : "#fda4af";
        ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillText(barrierLevel.toFixed(dec), padL + plotW + 4, yBar + 3);
      }

      // Live Spot Dot + Price Tag
      const ySpot = toY(snap.spot);
      const pulseR = 3.2 + 1.1 * Math.sin(frame * 0.12);
      ctx.fillStyle = "#34d399";
      ctx.beginPath();
      ctx.arc(splitX, ySpot, pulseR, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#e2e8f0";
      ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillText(snap.spot.toFixed(dec), padL + plotW + 4, ySpot + 3);

      // Top HUD Header Bar
      ctx.fillStyle = "#e2e8f0";
      ctx.font = "bold 10px ui-monospace, SFMono-Regular, Menlo, monospace";
      const headerTag = `${snap.symbol} · ${snap.contractType} ${snap.duration}${snap.durationUnit} · EV ${snap.evPct >= 0 ? "+" : ""}${snap.evPct.toFixed(1)}%`;
      ctx.fillText(headerTag, padL, 15);

      const gapBadge = `Δσ ${snap.volGapPct >= 0 ? "+" : ""}${snap.volGapPct.toFixed(1)}% · p* ${(snap.pPosterior * 100).toFixed(1)}% vs ${(snap.pImplied * 100).toFixed(1)}%`;
      ctx.fillStyle = snap.evPct >= 5 ? "#34d399" : "#fbbf24";
      ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
      const badgeW = ctx.measureText(gapBadge).width;
      ctx.fillText(gapBadge, Math.max(padL + 175, cssW - badgeW - 8), 15);

      // Bottom Legend / Live Early-Harvest Progress Strip
      if (snap.isLiveTicket) {
        const barY = cssH - 13;
        ctx.fillStyle = "rgba(30, 41, 59, 0.9)";
        ctx.fillRect(padL, barY, plotW, 7);
        const fillFrac = clampGap(snap.capturePct / 100, 0, 1);
        ctx.fillStyle = snap.capturePct >= snap.harvestTargetPct ? "#34d399" : "#38bdf8";
        ctx.fillRect(padL, barY, plotW * fillFrac, 7);

        const targetX = padL + plotW * clampGap(snap.harvestTargetPct / 100, 0, 1);
        ctx.strokeStyle = "#fbbf24";
        ctx.beginPath();
        ctx.moveTo(targetX, barY - 2);
        ctx.lineTo(targetX, barY + 9);
        ctx.stroke();

        ctx.fillStyle = "#cbd5e1";
        ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillText(`Harvest ${snap.capturePct.toFixed(0)}%/${snap.harvestTargetPct}%`, padL + plotW + 4, barY + 6);
      } else {
        ctx.fillStyle = "rgba(148, 163, 184, 0.8)";
        ctx.font = "9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillText(
          "Amber = Deriv Implied Vol Cone   Emerald = N0=24 Shrunk Realized Cone   Cyan Moat = +0.583σ BGK Shift",
          padL,
          cssH - 6,
        );
      }

      rafId = window.requestAnimationFrame(draw);
    };

    rafId = window.requestAnimationFrame(draw);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, []);

  return (
    <div className="w-full overflow-hidden rounded-xl border border-slate-800 bg-[#060b14]">
      <canvas ref={canvasRef} className="block h-[216px] w-full" aria-label="Stochastic Volatility Gap Manifold" />
    </div>
  );
}
