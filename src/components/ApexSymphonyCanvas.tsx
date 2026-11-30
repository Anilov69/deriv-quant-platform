import { useEffect, useRef } from "react";
import type { ReactElement } from "react";
import { clampApex, decimalsForPip } from "@/utils/apexSymphonyMath";
import type { ApexTopologyId } from "@/utils/apexSymphonyMath";

export interface ApexCanvasState {
  symbol: string;
  topology: ApexTopologyId;
  topologyCode: string;
  spot: number;
  entrySpot: number;
  pipSize: number;
  sigmaBaseline: number;
  sigmaShrunk: number;
  innerOffset: number;
  outerOffset: number;
  polarity: 1 | -1;
  shortHorizonSec: number;
  longHorizonSec: number;
  evPct: number;
  bestCaseNet: number;
  zeroDoubleLoss: boolean;
  lastDigit: number;
  entropyBits: number;
  shieldOver2: boolean;
  targetMatchDigit: number | null;
  houseVaultUnlocked: boolean;
  isLiveRound: boolean;
  liveNetPnl: number;
  ratchetFloorPnl: number | null;
  recentSpots: readonly number[];
}

interface Props {
  state: ApexCanvasState | null;
}

function makeSeededRng(seed: number): () => number {
  let s = (seed >>> 0) || 0x9e3779b9;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) + 0.5) / 4294967296;
  };
}

function randStdNormal(rng: () => number): number {
  const u1 = Math.max(1e-9, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/**
 * Centerpiece 60fps Cross-Physics Phase-Manifold & Combinatorial Digit-Ring Visualizer.
 * Left viewport renders stopping-time subordinate barriers (T_short < T_long, b_in < b_out),
 * Bayesian-shrunk stochastic cones, and live trajectory shimmer; right HUD renders the
 * 10-node Combinatorial Digit Ring (0..9) + Shannon Entropy gauge.
 */
export default function ApexSymphonyCanvas({ state }: Props): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef<ApexCanvasState | null>(state);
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

    const render = () => {
      frame += 1;
      const snap = stateRef.current;
      const rect = canvas.getBoundingClientRect();
      const cssW = Math.max(300, Math.floor(rect.width || 360));
      const cssH = 236;
      const dpr = Math.min(2.5, window.devicePixelRatio || 1);

      if (canvas.width !== Math.floor(cssW * dpr) || canvas.height !== Math.floor(cssH * dpr)) {
        canvas.width = Math.floor(cssW * dpr);
        canvas.height = Math.floor(cssH * dpr);
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);

      // Deep obsidian-indigo background gradient
      const bgGrad = ctx.createLinearGradient(0, 0, cssW, cssH);
      bgGrad.addColorStop(0, "#050913");
      bgGrad.addColorStop(1, "#0b1222");
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, cssW, cssH);

      const compact = cssW < 430;
      const ringPanelW = compact ? 92 : 126;
      const padL = 10;
      const padT = 24;
      const padB = 22;
      const mainRightEdge = cssW - ringPanelW - 6;
      const plotW = Math.max(130, mainRightEdge - padL - 44);
      const plotH = cssH - padT - padB;

      // Subtle coordinate grid
      ctx.strokeStyle = "rgba(148, 163, 184, 0.08)";
      ctx.lineWidth = 1;
      for (let i = 0; i <= 4; i += 1) {
        const y = padT + (plotH * i) / 4;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + plotW, y);
        ctx.stroke();
      }

      // Vertical separator before Combinatorial Digit Ring HUD
      ctx.strokeStyle = "rgba(148, 163, 184, 0.14)";
      ctx.beginPath();
      ctx.moveTo(cssW - ringPanelW, 18);
      ctx.lineTo(cssW - ringPanelW, cssH - 12);
      ctx.stroke();

      if (!snap || snap.spot <= 0) {
        ctx.fillStyle = "rgba(148, 163, 184, 0.8)";
        ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillText("Warming 12-market Cross-Physics Synthesis Manifold…", padL + 6, padT + plotH * 0.5);
        rafId = window.requestAnimationFrame(render);
        return;
      }

      const anchor = snap.isLiveRound && snap.entrySpot > 0 ? snap.entrySpot : snap.spot;
      const longSec = Math.max(5, snap.longHorizonSec);
      const shortSec = clampApex(snap.shortHorizonSec, 1, longSec);
      const maxReach = Math.max(
        snap.outerOffset * 1.32,
        snap.sigmaShrunk * Math.sqrt(longSec) * 1.85,
        snap.pipSize * 30,
      );

      const toY = (price: number): number => {
        const norm = (anchor + maxReach - price) / (2 * maxReach);
        return padT + clampApex(norm, 0.03, 0.97) * plotH;
      };

      const splitX = padL + Math.floor(plotW * 0.3);
      const coneW = padL + plotW - splitX;
      const shortX = splitX + clampApex(shortSec / longSec, 0.18, 0.92) * coneW;

      // 1. Recent live tick trail (left 30%)
      const recent = snap.recentSpots.slice(-24);
      if (recent.length >= 2) {
        ctx.strokeStyle = "#38bdf8";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        recent.forEach((p, idx) => {
          const x = padL + (idx / (recent.length - 1)) * (splitX - padL);
          const y = toY(p);
          if (idx === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
      }

      // Entry / Now vertical axis + T_short stopping-time marker
      ctx.strokeStyle = "rgba(148, 163, 184, 0.28)";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(splitX, padT);
      ctx.lineTo(splitX, padT + plotH);
      if (snap.topology === "subordinate_scissors") {
        ctx.moveTo(shortX, padT);
        ctx.lineTo(shortX, padT + plotH);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // 2. Bayesian-Shrunk Stochastic Envelope Cone
      const segs = 22;
      ctx.fillStyle = "rgba(16, 185, 129, 0.12)";
      ctx.beginPath();
      for (let i = 0; i <= segs; i += 1) {
        const f = i / segs;
        const x = splitX + f * coneW;
        const dy = 1.45 * snap.sigmaShrunk * Math.sqrt(f * longSec);
        const y = toY(anchor + dy);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      for (let i = segs; i >= 0; i -= 1) {
        const f = i / segs;
        const x = splitX + f * coneW;
        const dy = 1.45 * snap.sigmaShrunk * Math.sqrt(f * longSec);
        ctx.lineTo(x, toY(anchor - dy));
      }
      ctx.closePath();
      ctx.fill();

      // 3. Subordinate Inner & Outer Barrier Geometry + Golden 2x Corridor Shading
      const dec = decimalsForPip(snap.pipSize);
      const innerPrice = anchor + snap.polarity * snap.innerOffset;
      const outerPrice = anchor + snap.polarity * snap.outerOffset;
      const yInner = toY(innerPrice);
      const yOuter = toY(outerPrice);

      if (snap.topology === "subordinate_scissors") {
        // Golden 2x Corridor between inner & outer barriers + Phase-2 extension
        ctx.fillStyle = "rgba(251, 191, 36, 0.13)";
        ctx.fillRect(splitX, Math.min(yInner, yOuter), coneW, Math.max(3, Math.abs(yOuter - yInner)));

        // Outer NOTOUCH Shield (stops at T_short = shortX)
        ctx.strokeStyle = "#f43f5e";
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(splitX, yOuter);
        ctx.lineTo(shortX, yOuter);
        ctx.stroke();

        // Inner ONETOUCH Wing (extends full T_long)
        ctx.strokeStyle = "#34d399";
        ctx.lineWidth = 1.7;
        ctx.beginPath();
        ctx.moveTo(splitX, yInner);
        ctx.lineTo(padL + plotW, yInner);
        ctx.stroke();

        ctx.fillStyle = "#fda4af";
        ctx.font = "9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillText(outerPrice.toFixed(dec), padL + plotW + 3, yOuter + 3);
        ctx.fillStyle = "#6ee7b7";
        ctx.fillText(innerPrice.toFixed(dec), padL + plotW + 3, yInner + 3);
      } else {
        ctx.strokeStyle = snap.topology === "quantum_house_cannon" ? "#fbbf24" : "#38bdf8";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(splitX, yInner);
        ctx.lineTo(padL + plotW, yInner);
        ctx.stroke();

        ctx.fillStyle = "#7dd3fc";
        ctx.font = "9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillText(innerPrice.toFixed(dec), padL + plotW + 3, yInner + 3);
      }

      // 4. 60fps Stochastic Sample Paths
      const rng = makeSeededRng(Math.floor(frame / 3) + Math.round(anchor * 10));
      ctx.lineWidth = 0.85;
      for (let p = 0; p < 16; p += 1) {
        let cur = anchor;
        ctx.strokeStyle = p % 4 === 0 ? "rgba(52, 211, 153, 0.25)" : "rgba(148, 163, 184, 0.13)";
        ctx.beginPath();
        ctx.moveTo(splitX, toY(cur));
        const steps = 14;
        const scale = Math.sqrt(longSec / steps);
        for (let s = 1; s <= steps; s += 1) {
          cur += randStdNormal(rng) * snap.sigmaShrunk * scale;
          ctx.lineTo(splitX + (s / steps) * coneW, toY(cur));
        }
        ctx.stroke();
      }

      // Live Spot Pulse
      const ySpot = toY(snap.spot);
      const rPulse = 3.2 + Math.sin(frame * 0.14) * 1.1;
      ctx.fillStyle = "#34d399";
      ctx.beginPath();
      ctx.arc(splitX, ySpot, rPulse, 0, Math.PI * 2);
      ctx.fill();

      // 5. Right HUD: 10-Node Combinatorial Digit Ring (0..9) + Entropy Meter
      const cx = cssW - ringPanelW * 0.5;
      const cy = padT + plotH * 0.48;
      const ringR = compact ? 30 : 38;

      ctx.strokeStyle = "rgba(148, 163, 184, 0.18)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
      ctx.stroke();

      for (let d = 0; d < 10; d += 1) {
        const angle = -Math.PI / 2 + (d * 2 * Math.PI) / 10;
        const nx = cx + Math.cos(angle) * ringR;
        const ny = cy + Math.sin(angle) * ringR;

        const isLast = d === snap.lastDigit;
        const isMatchTarget = snap.targetMatchDigit === d;
        const inShield = snap.shieldOver2 ? d >= 3 : d <= 6;

        ctx.fillStyle = isMatchTarget
          ? "#fbbf24"
          : isLast
            ? "#38bdf8"
            : inShield
              ? "rgba(16, 185, 129, 0.8)"
              : "rgba(71, 85, 105, 0.55)";
        ctx.beginPath();
        ctx.arc(nx, ny, isLast || isMatchTarget ? 5.2 : 3.8, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = isMatchTarget ? "#020617" : "#e2e8f0";
        ctx.font = "bold 7.5px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillText(String(d), nx - 2.3, ny + 2.6);
      }

      ctx.fillStyle = "#94a3b8";
      ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
      const entTxt = `H=${snap.entropyBits.toFixed(2)}b`;
      ctx.fillText(entTxt, cx - ctx.measureText(entTxt).width / 2, cy + 3);

      const vaultLabel = snap.houseVaultUnlocked ? "Ω-4 VAULT ON" : "SHIELD LOCK";
      ctx.fillStyle = snap.houseVaultUnlocked ? "#fbbf24" : "#34d399";
      ctx.font = "bold 8.5px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillText(vaultLabel, cx - ctx.measureText(vaultLabel).width / 2, cssH - 22);

      // Top & Bottom HUD Telemetry
      ctx.fillStyle = "#f8fafc";
      ctx.font = "bold 10px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillText(
        `${snap.topologyCode} · ${snap.symbol} · EV ${snap.evPct >= 0 ? "+" : ""}${snap.evPct.toFixed(1)}% · Max +$${snap.bestCaseNet.toFixed(2)}`,
        padL,
        15,
      );

      if (snap.isLiveRound) {
        const liveTag =
          `LIVE P&L: ${snap.liveNetPnl >= 0 ? "+" : ""}$${snap.liveNetPnl.toFixed(2)}` +
          (snap.ratchetFloorPnl !== null ? `  |  RATCHET FLOOR: +$${snap.ratchetFloorPnl.toFixed(2)}` : "");
        ctx.fillStyle = snap.liveNetPnl >= 0 ? "#34d399" : "#fda4af";
        ctx.font = "bold 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillText(liveTag, padL, cssH - 6);
      } else {
        ctx.fillStyle = "rgba(148, 163, 184, 0.82)";
        ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillText(
          snap.zeroDoubleLoss
            ? "0.00% Double-Loss Subordinate Moat (b_in < b_out, T_s < T_l) + 70% Digit Ring"
            : "Cross-Physics Synthesis: Shrunk Bipower Cone × Uncapped Ratchet × Digit Ring",
          padL,
          cssH - 6,
        );
      }

      rafId = window.requestAnimationFrame(render);
    };

    rafId = window.requestAnimationFrame(render);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  return (
    <div className="w-full overflow-hidden rounded-xl border border-slate-800 bg-[#050913]">
      <canvas ref={canvasRef} className="block h-[236px] w-full" aria-label="Apex Symphony Cross-Physics Manifold" />
    </div>
  );
}
