import { useEffect, useRef } from "react";
import type { ReactElement } from "react";
import type { DigitProfile, ShieldOption } from "@/utils/combinatorialMeshMath";

export interface CombinatorialMeshCanvasProps {
  profile: DigitProfile | null;
  matchDigits: readonly number[];
  shield: ShieldOption | null;
  expectedPayout: number;
  totalOutlay: number;
  liveRound: boolean;
}

export default function CombinatorialMeshCanvas(props: CombinatorialMeshCanvasProps): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let animationId = 0;
    const renderFrame = (time: number) => {
      const current = propsRef.current;
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(300, Math.floor(rect.width));
      const height = Math.max(280, Math.floor(rect.height));
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      if (canvas.width !== Math.floor(width * ratio) || canvas.height !== Math.floor(height * ratio)) {
        canvas.width = Math.floor(width * ratio);
        canvas.height = Math.floor(height * ratio);
      }

      ctx.save();
      ctx.scale(ratio, ratio);
      ctx.fillStyle = "#070b17";
      ctx.fillRect(0, 0, width, height);

      const centerX = width / 2;
      const centerY = Math.max(125, height * 0.48);
      const ringRadius = Math.min(width * 0.32, height * 0.34);
      const profile = current.profile;
      const maxDrought = Math.max(1, ...(profile?.ticksSinceLastSeen ?? [1]));
      const selected = new Set(current.matchDigits);
      const covered = new Set(current.shield?.coveredDigits ?? []);

      ctx.strokeStyle = "rgba(148, 163, 184, 0.28)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(centerX, centerY, ringRadius, 0, Math.PI * 2);
      ctx.stroke();

      if (current.shield) {
        const coveredAngles = current.shield.coveredDigits.map((digit) => -Math.PI / 2 + (digit / 10) * Math.PI * 2);
        const start = Math.min(...coveredAngles) - Math.PI / 10;
        const end = Math.max(...coveredAngles) + Math.PI / 10;
        ctx.strokeStyle = "rgba(52, 211, 153, 0.82)";
        ctx.lineWidth = 10;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.arc(centerX, centerY, ringRadius, start, end);
        ctx.stroke();
      }

      for (let digit = 0; digit < 10; digit += 1) {
        const angle = -Math.PI / 2 + (digit / 10) * Math.PI * 2;
        const drought = profile?.ticksSinceLastSeen[digit] ?? 0;
        const radius = ringRadius + 24 + Math.min(54, (drought / maxDrought) * 54);
        const x = centerX + Math.cos(angle) * radius;
        const y = centerY + Math.sin(angle) * radius;
        const isMatch = selected.has(digit);
        const isShield = covered.has(digit);

        ctx.strokeStyle = isMatch ? "#fbbf24" : isShield ? "rgba(52, 211, 153, .72)" : "rgba(100, 116, 139, .5)";
        ctx.lineWidth = isMatch ? 4 : 2;
        ctx.beginPath();
        ctx.moveTo(centerX + Math.cos(angle) * (ringRadius + 9), centerY + Math.sin(angle) * (ringRadius + 9));
        ctx.lineTo(x, y);
        ctx.stroke();

        ctx.fillStyle = isMatch ? "#fbbf24" : isShield ? "#34d399" : "#64748b";
        ctx.beginPath();
        ctx.arc(x, y, isMatch ? 15 : 12, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#07101a";
        ctx.font = "bold 11px ui-monospace, monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(digit), x, y);

        ctx.fillStyle = "#cbd5e1";
        ctx.font = "9px ui-monospace, monospace";
        ctx.fillText(String(drought) + "t", centerX + Math.cos(angle) * (radius + 18), centerY + Math.sin(angle) * (radius + 18));
      }

      const pulse = current.liveRound ? 11 + 3 * Math.sin(time * 0.008) : 9;
      ctx.fillStyle = current.liveRound ? "rgba(250, 204, 21, .22)" : "rgba(99, 102, 241, .2)";
      ctx.beginPath();
      ctx.arc(centerX, centerY, pulse * 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#f8fafc";
      ctx.font = "bold 10px ui-monospace, monospace";
      ctx.textAlign = "center";
      ctx.fillText(current.liveRound ? "LIVE MESH" : "DIGIT MESH", centerX, centerY - 5);
      ctx.fillStyle = "#cbd5e1";
      ctx.font = "9px ui-monospace, monospace";
      ctx.fillText("$" + current.expectedPayout.toFixed(2) + " est. / $" + current.totalOutlay.toFixed(2) + " outlay", centerX, centerY + 10);

      ctx.restore();
      animationId = window.requestAnimationFrame(renderFrame);
    };
    animationId = window.requestAnimationFrame(renderFrame);
    return () => window.cancelAnimationFrame(animationId);
  }, []);

  return (
    <div className="relative h-[360px] w-full overflow-hidden rounded-xl border border-emerald-500/25 bg-slate-950 sm:h-[420px]">
      <canvas
        ref={canvasRef}
        className="block h-full w-full"
        role="img"
        aria-label="Animated 0 to 9 digit mesh with per-digit drought bars, predicted match digits, shield arc, and payout preview"
      />
    </div>
  );
}
