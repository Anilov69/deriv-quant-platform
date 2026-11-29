import { useEffect, useRef } from "react";
import type { ReactElement } from "react";
import { clamp, decimalsForPip, formatScissorsDuration } from "@/utils/horizonScissorsMath";
import type { ScissorsDurationUnit, ScissorsPolarity } from "@/utils/horizonScissorsMath";

export interface ScissorsCanvasState {
  symbol: string;
  polarity: ScissorsPolarity;
  spot: number;
  entrySpot: number;
  innerOffset: number;
  outerOffset: number;
  separationRatio?: number;
  otStake?: number;
  ntStake?: number;
  shortDuration: number;
  shortUnit: ScissorsDurationUnit;
  longDuration: number;
  longUnit: ScissorsDurationUnit;
  shortSecEq: number;
  longSecEq: number;
  pipSize: number;
  sigmaRealized: number;
  calendarSkewPct: number;
  zone1SurgeNet: number;
  zone2DoubleWinNet: number;
  salvagedLossNet: number;
  isLive: boolean;
  elapsedSec: number;
  shieldSettled: boolean;
  shieldWon: boolean;
  recentSpots: readonly number[];
}

interface Props {
  state: ScissorsCanvasState | null;
}

const SIM_PATHS = 320;
const RENDER_PATHS = 75;

function seededRng(seed: number): () => number {
  let s = (seed >>> 0) || 0x85ebca6b;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) + 0.5) / 4294967296;
  };
}

function randNormal(rng: () => number): number {
  const u1 = Math.max(1e-9, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

export default function ScissorsPhaseCanvas({ state }: Props): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef<ScissorsCanvasState | null>(state);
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
    let tickCounter = 0;

    const render = () => {
      const snap = stateRef.current;
      const rect = canvas.getBoundingClientRect();
      const cssW = Math.max(280, Math.floor(rect.width || 360));
      const cssH = Math.min(240, Math.max(195, Math.floor(rect.height || 220)));
      const dpr = Math.min(2.5, window.devicePixelRatio || 1);
      if (canvas.width !== Math.floor(cssW * dpr) || canvas.height !== Math.floor(cssH * dpr)) {
        canvas.width = Math.floor(cssW * dpr);
        canvas.height = Math.floor(cssH * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);

      ctx.fillStyle = "rgba(7, 11, 19, 0.96)";
      ctx.fillRect(0, 0, cssW, cssH);

      const padL = 10;
      const padR = 62;
      const padT = 18;
      const padB = 22;
      const plotW = Math.max(140, cssW - padL - padR);
      const plotH = Math.max(100, cssH - padT - padB);

      // Subtle background grid
      ctx.strokeStyle = "rgba(148, 163, 184, 0.08)";
      ctx.lineWidth = 1;
      for (let g = 0; g <= 4; g += 1) {
        const y = padT + (plotH * g) / 4;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + plotW, y);
        ctx.stroke();
      }

      if (!snap || snap.spot <= 0) {
        ctx.fillStyle = "rgba(148, 163, 184, 0.78)";
        ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.textAlign = "center";
        ctx.fillText(
          "Connect Deriv to project the Two-Stage Stopping-Time Scissors Manifold",
          cssW / 2,
          cssH / 2,
        );
        return;
      }

      tickCounter += 1;
      const anchor = snap.isLive ? snap.entrySpot : snap.spot;
      const pol = snap.polarity;
      const bInnerPrice = anchor + pol * snap.innerOffset;
      const bOuterPrice = anchor + pol * snap.outerOffset;
      const salvagePrice = anchor - pol * (0.72 * snap.innerOffset);

      const totalSteps = Math.max(8, Math.min(35, Math.round(snap.longSecEq)));
      const shortSteps = clamp(Math.round((snap.shortSecEq / Math.max(1, snap.longSecEq)) * totalSteps), 2, totalSteps - 2);
      const sigma = Math.max(snap.pipSize, snap.sigmaRealized);

      const maxSpan = Math.max(snap.outerOffset * 1.55, sigma * Math.sqrt(totalSteps) * 2.4);
      const yMax = anchor + maxSpan;
      const yMin = anchor - maxSpan;
      const yRange = Math.max(snap.pipSize * 10, yMax - yMin);

      const toY = (price: number): number => padT + ((yMax - price) / yRange) * plotH;
      const xOrigin = padL + plotW * 0.16;
      const futureW = plotW * 0.84;
      const toStepX = (step: number): number => xOrigin + (step / totalSteps) * futureW;
      const xShieldEnd = toStepX(shortSteps);

      const yInner = clamp(toY(bInnerPrice), padT + 4, padT + plotH - 4);
      const yOuter = clamp(toY(bOuterPrice), padT + 2, padT + plotH - 2);
      const ySalvage = clamp(toY(salvagePrice), padT + 4, padT + plotH - 4);

      // Highlight Zone I (Surge Immunity Window [0, T_short] past B_outer)
      ctx.fillStyle = "rgba(56, 189, 248, 0.08)";
      if (pol > 0) {
        ctx.fillRect(xOrigin, padT, xShieldEnd - xOrigin, Math.max(0, yOuter - padT));
      } else {
        ctx.fillRect(xOrigin, yOuter, xShieldEnd - xOrigin, Math.max(0, padT + plotH - yOuter));
      }

      // Highlight Stage-1 Strict Separation Pocket [B_inner, B_outer) x [0, T_short] (early Golden 2x corridor!)
      if (Math.abs(yInner - yOuter) >= 1.5) {
        ctx.fillStyle = "rgba(16, 185, 129, 0.18)";
        const pocketTop = Math.min(yInner, yOuter);
        const pocketH = Math.abs(yInner - yOuter);
        ctx.fillRect(xOrigin, pocketTop, xShieldEnd - xOrigin, pocketH);
      }

      // Highlight Zone II (Golden Double-Harvest Window [T_short, T_long] beyond B_inner!)
      ctx.fillStyle = "rgba(16, 185, 129, 0.13)";
      if (pol > 0) {
        ctx.fillRect(xShieldEnd, padT, padL + plotW - xShieldEnd, Math.max(0, yInner - padT));
      } else {
        ctx.fillRect(xShieldEnd, yInner, padL + plotW - xShieldEnd, Math.max(0, padT + plotH - yInner));
      }

      // Simulate 320 memoryless paths and classify into Zone I (cyan), Zone II (emerald), Zone III/IV (slate/amber)
      const rng = seededRng(Math.floor(snap.spot * 1000) + Math.floor(tickCounter / 3) * 6151);
      const stride = Math.max(1, Math.floor(SIM_PATHS / RENDER_PATHS));
      let countZone1 = 0;
      let countZone2 = 0;

      for (let p = 0; p < SIM_PATHS; p += 1) {
        let s = snap.isLive ? snap.spot : anchor;
        let hitOuterShort = false;
        let hitInnerLong = false;
        const drawPath = p % stride === 0;
        const pts: Array<[number, number]> = drawPath ? [[xOrigin, toY(s)]] : [];

        for (let step = 1; step <= totalSteps; step += 1) {
          s += sigma * randNormal(rng);
          if (step <= shortSteps && pol * (s - anchor) >= snap.outerOffset) {
            hitOuterShort = true;
            hitInnerLong = true;
          }
          if (pol * (s - anchor) >= snap.innerOffset) {
            hitInnerLong = true;
          }
          if (drawPath) pts.push([toStepX(step), clamp(toY(s), padT, padT + plotH)]);
        }

        if (hitOuterShort) countZone1 += 1;
        else if (hitInnerLong) countZone2 += 1;

        if (drawPath && pts.length > 1) {
          ctx.strokeStyle = hitOuterShort
            ? "rgba(56, 189, 248, 0.22)"
            : hitInnerLong
              ? "rgba(52, 211, 153, 0.26)"
              : "rgba(148, 163, 184, 0.11)";
          ctx.lineWidth = hitInnerLong ? 1.0 : 0.75;
          ctx.beginPath();
          ctx.moveTo(pts[0][0], pts[0][1]);
          for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i][0], pts[i][1]);
          ctx.stroke();
        }
      }

      // Trailing historical spot trace up to xOrigin
      if (snap.recentSpots.length >= 2) {
        const tail = snap.recentSpots.slice(-16);
        ctx.strokeStyle = "rgba(226, 232, 240, 0.9)";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        tail.forEach((val, idx) => {
          const x = padL + (idx / (tail.length - 1)) * (xOrigin - padL);
          const y = clamp(toY(val), padT + 2, padT + plotH - 2);
          if (idx === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
      }

      // Vertical Phase Gate lines: t=0 and t=T_short (Shield Settlement Gate)
      ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(xOrigin, padT);
      ctx.lineTo(xOrigin, padT + plotH);
      ctx.stroke();

      ctx.strokeStyle = snap.shieldSettled ? "rgba(52, 211, 153, 0.75)" : "rgba(250, 204, 21, 0.65)";
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(xShieldEnd, padT);
      ctx.lineTo(xShieldEnd, padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);

      const dec = decimalsForPip(snap.pipSize);

      // Draw Outer NOTOUCH Shield Barrier [xOrigin -> xShieldEnd]
      ctx.strokeStyle = "rgba(56, 189, 248, 0.95)";
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(xOrigin, yOuter);
      ctx.lineTo(xShieldEnd, yOuter);
      ctx.stroke();
      ctx.fillStyle = "rgba(56, 189, 248, 0.95)";
      ctx.font = "8px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "left";
      ctx.fillText("NT " + bOuterPrice.toFixed(dec), padL + plotW + 3, yOuter + 3);

      // Draw Inner ONETOUCH Target Barrier [xOrigin -> end]
      ctx.strokeStyle = "rgba(52, 211, 153, 0.95)";
      ctx.lineWidth = 1.6;
      ctx.setLineDash([6, 3]);
      ctx.beginPath();
      ctx.moveTo(xOrigin, yInner);
      ctx.lineTo(padL + plotW, yInner);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = "rgba(52, 211, 153, 0.95)";
      ctx.fillText("OT " + bInnerPrice.toFixed(dec), padL + plotW + 3, yInner + (Math.abs(yInner - yOuter) < 10 ? 11 : 3));

      // Draw Phase-2 Optimal-Stopping Salvage Line [xShieldEnd -> end]
      ctx.strokeStyle = "rgba(251, 191, 36, 0.65)";
      ctx.lineWidth = 1.1;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(xShieldEnd, ySalvage);
      ctx.lineTo(padL + plotW, ySalvage);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = "rgba(251, 191, 36, 0.85)";
      ctx.fillText("SALVAGE", padL + plotW + 3, ySalvage + 3);

      // Live Spot Beacon (moves rightward with elapsedSec when live)
      const progressRatio = snap.isLive ? clamp(snap.elapsedSec / Math.max(1, snap.longSecEq), 0, 1) : 0;
      const liveX = xOrigin + progressRatio * futureW;
      const liveY = clamp(toY(snap.spot), padT + 3, padT + plotH - 3);
      ctx.fillStyle = "rgba(52, 211, 153, 1)";
      ctx.beginPath();
      ctx.arc(liveX, liveY, 3.6, 0, Math.PI * 2);
      ctx.fill();

      // Top HUD inside Canvas
      const winSimPct = (((countZone1 + countZone2) / SIM_PATHS) * 100).toFixed(1);
      const kDisp =
        snap.separationRatio ??
        (snap.outerOffset > 0 ? Number((snap.innerOffset / snap.outerOffset).toFixed(2)) : 1);
      ctx.fillStyle = "rgba(226, 232, 240, 0.92)";
      ctx.font = "bold 9px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "left";
      ctx.fillText(
        snap.symbol +
          " · NT(" +
          formatScissorsDuration(snap.shortDuration, snap.shortUnit) +
          ") × OT(" +
          formatScissorsDuration(snap.longDuration, snap.longUnit) +
          ") · k=" +
          kDisp.toFixed(2) +
          " · Green " +
          winSimPct +
          "% · Skew " +
          (snap.calendarSkewPct >= 0 ? "+" : "") +
          snap.calendarSkewPct.toFixed(1) +
          "%",
        padL + 4,
        padT - 5,
      );

      // Bottom Stage Labels
      ctx.fillStyle = "rgba(56, 189, 248, 0.85)";
      ctx.font = "8px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillText("STAGE 1: SHIELD (" + formatScissorsDuration(snap.shortDuration, snap.shortUnit) + ")", xOrigin + 2, cssH - 6);
      ctx.fillStyle = "rgba(52, 211, 153, 0.9)";
      ctx.fillText(
        "STAGE 2: GOLDEN 2× WINDOW (+" + snap.zone2DoubleWinNet.toFixed(2) + ")",
        xShieldEnd + 4,
        cssH - 6,
      );
    };

    const tick = () => {
      render();
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  return (
    <div className="w-full overflow-hidden rounded border border-line bg-ink">
      <canvas
        ref={canvasRef}
        className="block h-[215px] max-h-[240px] w-full"
        aria-label="Horizon Scissors stopping-time manifold visualization"
      />
    </div>
  );
}
