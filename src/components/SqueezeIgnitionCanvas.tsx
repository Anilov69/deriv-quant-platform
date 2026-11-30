/**
 * Page 05 — 60fps Dual-Pane Retail + Quant Visualizer (src/components/SqueezeIgnitionCanvas.tsx).
 *
 * Top Pane: Live Tick Trajectory + Bollinger Bands (20, 2.0) + Keltner Channels (20, 1.5)
 *           + EMA 9/21 Trend Ribbon + Shaded ICT Fair Value Gap (FVG) + Liquidity Sweep Level
 *           + Active Entry / ONETOUCH Target Barrier Line.
 * Bottom Pane: John Carter TTM Squeeze Zero-Line Dots (Red = Coiled, Green = Fired!)
 *              + 16-Bar Linear-Regression Momentum Histogram.
 */

import { useEffect, useRef } from "react";
import type { ReactElement } from "react";
import { computeEmaSeries, decimalsForPip } from "@/utils/squeezeIgnitionMath";
import type { SqueezeTelemetry } from "@/utils/squeezeIgnitionMath";

export interface SqueezeCanvasProps {
  telemetry: SqueezeTelemetry | null;
  recentQuotes: readonly number[];
  activeEntrySpot: number | null;
  activeTargetBarrier: number | null;
  activeStep: 1 | 2 | 3;
  vaultedUsd: number;
}

export default function SqueezeIgnitionCanvas(props: SqueezeCanvasProps): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const propsRef = useRef<SqueezeCanvasProps>(props);
  propsRef.current = props;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof window === "undefined") return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;
    const render = (ts: number) => {
      const p = propsRef.current;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(300, Math.floor(rect.width));
      const h = Math.max(230, Math.floor(rect.height));

      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
      }

      ctx.save();
      ctx.scale(dpr, dpr);

      // Deep terminal background
      const bg = ctx.createLinearGradient(0, 0, 0, h);
      bg.addColorStop(0, "#050b16");
      bg.addColorStop(1, "#091224");
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);

      const tel = p.telemetry;
      const quotes = p.recentQuotes.slice(-46);

      if (!tel || quotes.length < 6) {
        ctx.fillStyle = "rgba(148, 163, 184, 0.85)";
        ctx.font = "12px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.textAlign = "center";
        ctx.fillText("Seeding 10-Market TTM Squeeze & SMC Liquidity Manifold…", w / 2, h / 2);
        ctx.restore();
        rafId = window.requestAnimationFrame(render);
        return;
      }

      const padX = 12;
      const topY = 26;
      const splitY = Math.floor(h * 0.68);
      const chartH = splitY - topY - 8;
      const chartW = w - padX * 2 - 54; // Reserve right price gutter

      // Compute rolling EMA9, EMA21 & Bollinger bounds for visible quotes
      const ema9 = computeEmaSeries(quotes, 9);
      const ema21 = computeEmaSeries(quotes, 21);

      const allPricePoints: number[] = [
        ...quotes,
        tel.bbUpper,
        tel.bbLower,
        tel.kcUpper,
        tel.kcLower,
      ];
      if (p.activeEntrySpot !== null) allPricePoints.push(p.activeEntrySpot);
      if (p.activeTargetBarrier !== null) allPricePoints.push(p.activeTargetBarrier);
      if (tel.sweep) allPricePoints.push(tel.sweep.sweptLevel);

      let minP = Math.min(...allPricePoints);
      let maxP = Math.max(...allPricePoints);
      const span = Math.max(tel.pipSize * 12, maxP - minP);
      minP -= span * 0.1;
      maxP += span * 0.1;
      const pSpan = Math.max(1e-9, maxP - minP);

      const xOf = (idx: number): number =>
        padX + (quotes.length <= 1 ? chartW : (idx / (quotes.length - 1)) * chartW);
      const yOf = (price: number): number =>
        topY + chartH - ((price - minP) / pSpan) * chartH;

      // Subtle horizontal grid lines
      ctx.strokeStyle = "rgba(51, 65, 85, 0.28)";
      ctx.lineWidth = 1;
      for (let g = 0; g <= 3; g += 1) {
        const gy = topY + (chartH * g) / 3;
        ctx.beginPath();
        ctx.moveTo(padX, gy);
        ctx.lineTo(padX + chartW, gy);
        ctx.stroke();
      }

      // Keltner Channel band (rightmost projection envelope)
      const kcTopY = yOf(tel.kcUpper);
      const kcBotY = yOf(tel.kcLower);
      ctx.strokeStyle = "rgba(251, 191, 36, 0.48)";
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(padX + chartW * 0.35, kcTopY);
      ctx.lineTo(padX + chartW, kcTopY);
      ctx.moveTo(padX + chartW * 0.35, kcBotY);
      ctx.lineTo(padX + chartW, kcBotY);
      ctx.stroke();
      ctx.setLineDash([]);

      // Bollinger Bands envelope + Squeeze Coil shading
      const bbTopY = yOf(tel.bbUpper);
      const bbBotY = yOf(tel.bbLower);
      ctx.fillStyle = tel.squeezeOn
        ? "rgba(244, 63, 94, 0.09)"
        : tel.squeezeFired
          ? "rgba(16, 185, 129, 0.10)"
          : "rgba(56, 189, 248, 0.06)";
      ctx.fillRect(padX + chartW * 0.35, bbTopY, chartW * 0.65, Math.max(2, bbBotY - bbTopY));

      ctx.strokeStyle = tel.squeezeOn ? "rgba(244, 63, 94, 0.72)" : "rgba(56, 189, 248, 0.75)";
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(padX + chartW * 0.35, bbTopY);
      ctx.lineTo(padX + chartW, bbTopY);
      ctx.moveTo(padX + chartW * 0.35, bbBotY);
      ctx.lineTo(padX + chartW, bbBotY);
      ctx.stroke();

      // ICT Fair Value Gap (FVG) Zone
      if (tel.fvg) {
        const fTop = yOf(tel.fvg.top);
        const fBot = yOf(tel.fvg.bottom);
        const fy = Math.min(fTop, fBot);
        const fh = Math.max(4, Math.abs(fBot - fTop));
        ctx.fillStyle =
          tel.fvg.direction === "BULL"
            ? "rgba(16, 185, 129, 0.20)"
            : "rgba(244, 63, 94, 0.20)";
        ctx.fillRect(padX + chartW * 0.68, fy, chartW * 0.32, fh);
        ctx.fillStyle = tel.fvg.direction === "BULL" ? "#6ee7b7" : "#fda4af";
        ctx.font = "bold 9px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.textAlign = "left";
        ctx.fillText(`FVG ${tel.fvg.direction}`, padX + chartW * 0.7, fy + 9);
      }

      // SMC Liquidity Sweep Level
      if (tel.sweep) {
        const swY = yOf(tel.sweep.sweptLevel);
        ctx.strokeStyle = "#c084fc";
        ctx.lineWidth = 1.2;
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(padX + chartW * 0.25, swY);
        ctx.lineTo(padX + chartW, swY);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = "#e9d5ff";
        ctx.font = "bold 9px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.textAlign = "left";
        ctx.fillText(
          `SMC ${tel.sweep.direction === "BULL" ? "SSL" : "BSL"} SWEEP`,
          padX + chartW * 0.26,
          swY - 4,
        );
      }

      // EMA 9 & EMA 21 Ribbon
      ctx.strokeStyle = "rgba(52, 211, 153, 0.65)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (let i = 0; i < ema9.length; i += 1) {
        const x = xOf(i);
        const y = yOf(ema9[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      ctx.strokeStyle = "rgba(251, 146, 60, 0.58)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (let i = 0; i < ema21.length; i += 1) {
        const x = xOf(i);
        const y = yOf(ema21[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Active Trade Entry & Target Barrier
      if (p.activeEntrySpot !== null) {
        const ey = yOf(p.activeEntrySpot);
        ctx.strokeStyle = "rgba(226, 232, 240, 0.65)";
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(padX, ey);
        ctx.lineTo(padX + chartW, ey);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (p.activeTargetBarrier !== null) {
        const by = yOf(p.activeTargetBarrier);
        ctx.strokeStyle = "#34d399";
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(padX + chartW * 0.4, by);
        ctx.lineTo(padX + chartW, by);
        ctx.stroke();
        ctx.fillStyle = "#6ee7b7";
        ctx.font = "bold 9px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.textAlign = "right";
        ctx.fillText("ROCKET TARGET", padX + chartW - 4, by - 4);
      }

      // Main Price Trajectory
      ctx.strokeStyle = "#f8fafc";
      ctx.lineWidth = 1.9;
      ctx.beginPath();
      for (let i = 0; i < quotes.length; i += 1) {
        const x = xOf(i);
        const y = yOf(quotes[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Live Pulsing Spot Dot & Right Price Tag
      const lastX = xOf(quotes.length - 1);
      const lastY = yOf(tel.spot);
      const pulse = 3.5 + 1.8 * Math.sin(ts * 0.008);
      ctx.fillStyle = tel.direction === "BULL" ? "rgba(52, 211, 153, 0.3)" : "rgba(244, 63, 94, 0.3)";
      ctx.beginPath();
      ctx.arc(lastX, lastY, pulse + 3, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = tel.direction === "BULL" ? "#34d399" : "#fb7185";
      ctx.beginPath();
      ctx.arc(lastX, lastY, 3.2, 0, Math.PI * 2);
      ctx.fill();

      const dec = decimalsForPip(tel.pipSize);
      ctx.fillStyle = "#e2e8f0";
      ctx.font = "bold 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "left";
      ctx.fillText(tel.spot.toFixed(dec), padX + chartW + 5, clampY(lastY + 3, topY + 8, splitY - 6));

      // Top HUD Ribbon
      ctx.fillStyle = "#f8fafc";
      ctx.font = "bold 10.5px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "left";
      const badgeTxt = `${tel.symbol} · ${tel.signalKind.replace(/_/g, " ")} (${tel.direction} ${tel.confluenceScore}/100)`;
      ctx.fillText(badgeTxt, padX, 16);

      ctx.fillStyle = "#fcd34d";
      ctx.textAlign = "right";
      ctx.fillText(
        `STEP ${p.activeStep}/3 · VAULT +$${p.vaultedUsd.toFixed(2)}`,
        w - padX,
        16,
      );

      // ----------------------------------------------------------------
      // Bottom Pane: TTM Squeeze Dots & Momentum Histogram
      // ----------------------------------------------------------------
      ctx.strokeStyle = "rgba(71, 85, 105, 0.55)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padX, splitY);
      ctx.lineTo(w - padX, splitY);
      ctx.stroke();

      const oscTop = splitY + 8;
      const oscH = h - oscTop - 10;
      const zeroY = oscTop + oscH * 0.5;

      ctx.strokeStyle = "rgba(100, 116, 139, 0.35)";
      ctx.beginPath();
      ctx.moveTo(padX, zeroY);
      ctx.lineTo(padX + chartW, zeroY);
      ctx.stroke();

      const bars = tel.recentMomentumBars;
      const flags = tel.recentSqueezeFlags;
      if (bars.length > 0) {
        const maxAbsMom = Math.max(0.8, ...bars.map((b) => Math.abs(b)));
        const slotW = chartW / Math.max(8, bars.length);
        const barW = Math.max(4, slotW * 0.62);

        for (let i = 0; i < bars.length; i += 1) {
          const val = bars[i];
          const prev = i > 0 ? bars[i - 1] : 0;
          const bx = padX + i * slotW + (slotW - barW) * 0.5;
          const bh = (Math.abs(val) / maxAbsMom) * (oscH * 0.44);

          if (val >= 0) {
            ctx.fillStyle = val >= prev ? "#22d3ee" : "#2563eb";
            ctx.fillRect(bx, zeroY - bh, barW, bh);
          } else {
            ctx.fillStyle = val <= prev ? "#f43f5e" : "#f59e0b";
            ctx.fillRect(bx, zeroY, barW, bh);
          }

          // TTM Squeeze Zero-Line Dot (Red = Coiled inside Keltner, Emerald = Released!)
          const sq = flags[i] ?? false;
          ctx.fillStyle = sq ? "#ef4444" : "#10b981";
          ctx.beginPath();
          ctx.arc(bx + barW * 0.5, zeroY, 2.7, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      ctx.fillStyle = tel.squeezeOn
        ? "#fca5a5"
        : tel.squeezeFired
          ? "#6ee7b7"
          : "#94a3b8";
      ctx.font = "bold 9px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "left";
      ctx.fillText(
        tel.squeezeOn
          ? `● SQUEEZE COILED (BB/KC ${tel.squeezeRatio.toFixed(2)})`
          : tel.squeezeFired
            ? `● SQUEEZE FIRED! (Mom ${tel.momentumNow >= 0 ? "+" : ""}${tel.momentumNow.toFixed(2)})`
            : `● RSI ${tel.rsi14.toFixed(0)} · Mom ${tel.momentumNow >= 0 ? "+" : ""}${tel.momentumNow.toFixed(2)}`,
        padX + 2,
        oscTop + 8,
      );

      ctx.restore();
      rafId = window.requestAnimationFrame(render);
    };

    rafId = window.requestAnimationFrame(render);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  return (
    <div className="relative h-60 w-full overflow-hidden rounded-xl border border-slate-800 bg-slate-950 sm:h-64">
      <canvas ref={canvasRef} className="block h-full w-full" />
    </div>
  );
}

function clampY(y: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, y));
}
