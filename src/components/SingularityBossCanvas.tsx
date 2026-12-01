/**
 * Page 12 — 60fps 12-Node Orbital Entanglement & Bayesian Reactor Canvas
 * (src/components/SingularityBossCanvas.tsx).
 *
 * Left Viewport: 12-Market Volatility Phase Ring where each market's radius breathes
 *   dynamically with its live realized/baseline volatility ratio rho_i:
 *   - Inner Cryo Core (rho < 0.92): Quiet Anchor i* (5t NOTOUCH)
 *   - Outer Corona (rho > 1.06): Surge Spear j* (6t–10t ONETOUCH)
 *   - Animated Bezier Plasma Entanglement Arc linking i* <---> j* with traveling photons!
 * Right Viewport: 4-Arm Online Bayesian Thompson Bandit Posteriors (Σ-1..Σ-4) +
 *   Peters (2019) Ergodic Vault Floor & Free House Energy Supernova Gauge.
 */

import { useEffect, useRef } from "react";
import type { ReactElement } from "react";
import { BOSS_ARM_META, BOSS_REACTOR_UNLOCK_USD, banditPosteriorMean, clampBoss } from "@/utils/singularityBossMath";
import type {
  BossArmId,
  BossBanditState,
  BossBlueprint,
  BossMarketNode,
  ErgodicVaultState,
} from "@/utils/singularityBossMath";

export interface SingularityCanvasProps {
  nodes: readonly BossMarketNode[];
  blueprint: BossBlueprint | null;
  quietSymbol: string | null;
  surgeSymbol: string | null;
  dispersionSpread: number;
  bandit: BossBanditState;
  vault: ErgodicVaultState;
  isLiveRound: boolean;
  liveRoundNet: number;
}

const ARMS_ORDER: readonly BossArmId[] = [
  "dispersion_entangler",
  "orthogonal_eigen_lock",
  "subordinate_shield",
  "house_singularity_reactor",
];

export default function SingularityBossCanvas(props: SingularityCanvasProps): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const propsRef = useRef<SingularityCanvasProps>(props);
  propsRef.current = props;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof window === "undefined") return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;
    const draw = (ts: number) => {
      const p = propsRef.current;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(310, Math.floor(rect.width));
      const h = Math.max(255, Math.floor(rect.height));

      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
      }

      ctx.save();
      ctx.scale(dpr, dpr);

      // Deep cosmic obsidian gradient
      const bg = ctx.createLinearGradient(0, 0, w, h);
      bg.addColorStop(0, "#040611");
      bg.addColorStop(0.55, "#090d1f");
      bg.addColorStop(1, "#120822");
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);

      const compact = w < 560;
      const ringCenterX = compact ? w * 0.5 : w * 0.31;
      const ringCenterY = compact ? h * 0.44 : h * 0.52;
      const maxOrbitR = compact ? Math.min(w * 0.36, h * 0.33) : Math.min(w * 0.25, h * 0.39);
      const eqR = maxOrbitR * 0.72;
      const cryoR = maxOrbitR * 0.44;

      // Concentric Phase Orbits: Cryo Core, Equilibrium, Super-Diffusive Corona
      ctx.strokeStyle = "rgba(34, 211, 238, 0.22)";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.arc(ringCenterX, ringCenterY, cryoR, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = "rgba(148, 163, 184, 0.28)";
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(ringCenterX, ringCenterY, eqR, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = "rgba(244, 63, 94, 0.26)";
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.arc(ringCenterX, ringCenterY, maxOrbitR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Compute 12 orbital node coordinates
      const nodeCoords = new Map<string, { x: number; y: number; node: BossMarketNode }>();
      const count = Math.max(1, p.nodes.length);

      p.nodes.forEach((node, idx) => {
        const angle = -Math.PI / 2 + (idx / count) * Math.PI * 2 + Math.sin(ts * 0.0005 + idx) * 0.015;
        const effRho = node.ready ? clampBoss(Math.max(node.rho, node.fastRho * 0.96), 0.65, 1.45) : 1.0;
        const normR =
          effRho <= 1.0
            ? cryoR + ((effRho - 0.65) / 0.35) * (eqR - cryoR)
            : eqR + ((effRho - 1.0) / 0.45) * (maxOrbitR - eqR);
        const x = ringCenterX + Math.cos(angle) * normR;
        const y = ringCenterY + Math.sin(angle) * normR;
        nodeCoords.set(node.symbol, { x, y, node });
      });

      // Draw Entanglement Plasma Beam between Quiet Anchor i* and Surge Spear j*
      const symA = p.blueprint?.secondarySymbol ?? p.quietSymbol;
      const symB = p.blueprint?.primarySymbol ?? p.surgeSymbol;
      const coordA = symA ? nodeCoords.get(symA) : undefined;
      const coordB = symB ? nodeCoords.get(symB) : undefined;

      if (coordA && coordB && coordA.node.symbol !== coordB.node.symbol) {
        const grad = ctx.createLinearGradient(coordA.x, coordA.y, coordB.x, coordB.y);
        grad.addColorStop(0, "#22d3ee");
        grad.addColorStop(0.5, "#c084fc");
        grad.addColorStop(1, "#f43f5e");

        ctx.strokeStyle = grad;
        ctx.lineWidth = p.isLiveRound ? 2.8 : 2.0;
        ctx.beginPath();
        ctx.moveTo(coordA.x, coordA.y);
        ctx.quadraticCurveTo(ringCenterX, ringCenterY, coordB.x, coordB.y);
        ctx.stroke();

        // Traveling entangled photons along quadratic Bezier curve
        for (let k = 0; k < 3; k += 1) {
          const tParam = ((ts * 0.00075 + k / 3) % 1 + 1) % 1;
          const omt = 1 - tParam;
          const px = omt * omt * coordA.x + 2 * omt * tParam * ringCenterX + tParam * tParam * coordB.x;
          const py = omt * omt * coordA.y + 2 * omt * tParam * ringCenterY + tParam * tParam * coordB.y;
          ctx.fillStyle = "#f8fafc";
          ctx.beginPath();
          ctx.arc(px, py, 2.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Singularity Core Nucleus
      const corePulse = 12 + 2.5 * Math.sin(ts * 0.006);
      const coreGlow = ctx.createRadialGradient(
        ringCenterX,
        ringCenterY,
        2,
        ringCenterX,
        ringCenterY,
        corePulse * 2.1,
      );
      coreGlow.addColorStop(0, p.vault.reactorUnlocked ? "rgba(250, 204, 21, 0.55)" : "rgba(192, 132, 252, 0.45)");
      coreGlow.addColorStop(1, "rgba(15, 23, 42, 0)");
      ctx.fillStyle = coreGlow;
      ctx.beginPath();
      ctx.arc(ringCenterX, ringCenterY, corePulse * 2.1, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = "#f8fafc";
      ctx.font = "bold 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "center";
      ctx.fillText(p.blueprint?.armCode ?? "Ω-BOSS", ringCenterX, ringCenterY - 2);
      ctx.fillStyle = "#c084fc";
      ctx.font = "bold 8.5px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillText(`Δρ ${p.dispersionSpread.toFixed(2)}`, ringCenterX, ringCenterY + 10);

      // Render 12 Market Nodes
      for (const { x, y, node } of nodeCoords.values()) {
        const isQuiet = node.symbol === symA;
        const isSurge = node.symbol === symB;
        const r = isQuiet || isSurge ? 5.2 : 3.4;

        if (isQuiet || isSurge) {
          ctx.fillStyle = isQuiet ? "rgba(34, 211, 238, 0.28)" : "rgba(244, 63, 94, 0.30)";
          ctx.beginPath();
          ctx.arc(x, y, r + 4.5, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.fillStyle = !node.ready
          ? "#475569"
          : isQuiet
            ? "#22d3ee"
            : isSurge
              ? "#fb7185"
              : node.rho < 0.95
                ? "#38bdf8"
                : node.fastRho > 1.06
                  ? "#fbbf24"
                  : "#cbd5e1";
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = isQuiet ? "#67e8f9" : isSurge ? "#fda4af" : "rgba(203, 213, 225, 0.8)";
        ctx.font =
          (isQuiet || isSurge ? "bold " : "") + "8.5px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.textAlign = x >= ringCenterX ? "left" : "right";
        const labelOffset = x >= ringCenterX ? 7 : -7;
        ctx.fillText(node.symbol, x + labelOffset, y + 3);
      }

      // Top-left header label
      ctx.fillStyle = "#e2e8f0";
      ctx.font = "bold 10px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "left";
      ctx.fillText("12-NODE CROSS-SYMBOL ENTANGLEMENT RING", 12, 16);

      // ----------------------------------------------------------------
      // Right Panel (Desktop) or Bottom Strip (Compact): 4-Arm Bandit + Ergodic Vault
      // ----------------------------------------------------------------
      if (!compact) {
        const panelX = Math.floor(w * 0.6);
        const panelW = w - panelX - 14;

        ctx.strokeStyle = "rgba(71, 85, 105, 0.4)";
        ctx.beginPath();
        ctx.moveTo(panelX - 10, 14);
        ctx.lineTo(panelX - 10, h - 14);
        ctx.stroke();

        ctx.fillStyle = "#e2e8f0";
        ctx.font = "bold 10px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.textAlign = "left";
        ctx.fillText("THOMPSON BANDIT POSTERIORS", panelX, 20);

        ARMS_ORDER.forEach((armId, idx) => {
          const meta = BOSS_ARM_META[armId];
          const post = p.bandit[armId];
          const mean = banditPosteriorMean(post);
          const active = p.blueprint?.arm === armId;
          const by = 34 + idx * 36;

          ctx.fillStyle = active ? "#f8fafc" : "#94a3b8";
          ctx.font = (active ? "bold " : "") + "9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
          ctx.textAlign = "left";
          ctx.fillText(`${meta.code} ${meta.name.slice(0, 22)}`, panelX, by + 9);

          ctx.fillStyle = active ? "#c084fc" : "#cbd5e1";
          ctx.textAlign = "right";
          ctx.fillText(`${(mean * 100).toFixed(1)}% (${post.wins}W/${post.losses}L)`, panelX + panelW, by + 9);

          // Bar track
          ctx.fillStyle = "rgba(30, 41, 59, 0.9)";
          ctx.fillRect(panelX, by + 14, panelW, 8);

          const fillW = clampBoss(mean, 0.08, 1) * panelW;
          ctx.fillStyle =
            armId === "house_singularity_reactor"
              ? "#facc15"
              : active
                ? "#c084fc"
                : "#38bdf8";
          ctx.fillRect(panelX, by + 14, fillW, 8);
        });

        // Ergodic Vault & House-Energy Reactor Gauge
        const vy = 192;
        ctx.fillStyle = "#e2e8f0";
        ctx.font = "bold 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.textAlign = "left";
        ctx.fillText("ERGODIC VAULT & SUPERNOVA ENERGY", panelX, vy);

        const energyRatio = clampBoss(p.vault.freeHouseEnergy / BOSS_REACTOR_UNLOCK_USD, 0, 1);
        ctx.fillStyle = "rgba(30, 41, 59, 0.95)";
        ctx.fillRect(panelX, vy + 8, panelW, 11);

        const eGrad = ctx.createLinearGradient(panelX, 0, panelX + panelW, 0);
        eGrad.addColorStop(0, "#10b981");
        eGrad.addColorStop(1, "#facc15");
        ctx.fillStyle = eGrad;
        ctx.fillRect(panelX, vy + 8, panelW * energyRatio, 11);

        ctx.fillStyle = p.vault.reactorUnlocked ? "#fde047" : "#94a3b8";
        ctx.font = "bold 9px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillText(
          p.vault.reactorUnlocked
            ? `⚡ Σ-4 SUPERNOVA UNLOCKED (Free +$${p.vault.freeHouseEnergy.toFixed(2)} | Vault +$${p.vault.effectiveVaultFloor.toFixed(2)})`
            : p.isLiveRound
              ? `LIVE ENTANGLED MTM: ${p.liveRoundNet >= 0 ? "+" : ""}$${p.liveRoundNet.toFixed(2)}`
              : `Vault Floor +$${p.vault.effectiveVaultFloor.toFixed(2)} · Free Energy +$${p.vault.freeHouseEnergy.toFixed(2)} / $${BOSS_REACTOR_UNLOCK_USD.toFixed(2)}`,
          panelX,
          vy + 33,
        );
      } else {
        // Compact Mobile Footer Strip
        ctx.fillStyle = p.vault.reactorUnlocked ? "#fde047" : "#c084fc";
        ctx.font = "bold 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.textAlign = "center";
        ctx.fillText(
          p.isLiveRound
            ? `LIVE ENTANGLED ROUND: ${p.liveRoundNet >= 0 ? "+" : ""}$${p.liveRoundNet.toFixed(2)}`
            : `Entangled: ${symA ?? "—"} ⊥ ${symB ?? "—"} · Vault +$${p.vault.effectiveVaultFloor.toFixed(2)} · Energy +$${p.vault.freeHouseEnergy.toFixed(2)}`,
          w * 0.5,
          h - 12,
        );
      }

      ctx.restore();
      rafId = window.requestAnimationFrame(draw);
    };

    rafId = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  return (
    <div className="relative h-64 w-full overflow-hidden rounded-xl border border-purple-500/30 bg-slate-950 sm:h-68">
      <canvas ref={canvasRef} className="block h-full w-full" />
    </div>
  );
}
