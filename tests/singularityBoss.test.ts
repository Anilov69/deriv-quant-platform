import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Tick } from "@/deriv";
import SingularityBossPage from "@/pages/SingularityBossPage";
import {
  analyzeBossMarketNode,
  computeBossSessionSummary,
  computeErgodicVaultState,
  computeIndependentPairProbs,
  makeInitialBanditState,
  updateBanditPosterior,
} from "@/utils/singularityBossMath";

function makeTicks(prices: readonly number[]): Tick[] {
  return prices.map((quote, index) => ({ epoch: 1_700_000_000 + index, quote }));
}

describe("SingularityBossPage render", () => {
  it("renders the disconnected dashboard and canvas without browser APIs", () => {
    const html = renderToStaticMarkup(
      createElement(SingularityBossPage, {
        sessionRef: { current: null },
        connected: false,
        accounts: [],
        accountId: "",
        accountKind: "unknown",
        balance: null,
        currency: "USD",
        onConnect: () => undefined,
        onAccountChange: () => undefined,
        onNotice: () => undefined,
        bindContractListener: () => undefined,
        bindNavigationGuard: () => undefined,
      }),
    );

    expect(html).toContain("THE OMEGA SINGULARITY ENGINE");
    expect(html).toContain("Connect your Deriv session");
    expect(html).toContain("12-Market Order-Statistic Volatility Dispersion Constellation");
    expect(html).toContain("<canvas");
  });
});

describe("SingularityBoss math", () => {
  it("keeps independent-pair outcome probabilities normalized", () => {
    const result = computeIndependentPairProbs(0.7, 0.4);

    expect(result.pBothWin).toBeCloseTo(0.28);
    expect(result.pAtLeastOneWins).toBeCloseTo(0.82);
    expect(result.pBothWin + result.pOnlyA + result.pOnlyB + result.pBothLose).toBeCloseTo(1);
  });

  it("unlocks the reactor only when free energy reaches its threshold", () => {
    expect(computeErgodicVaultState(0.69, 0.69).reactorUnlocked).toBe(false);
    expect(computeErgodicVaultState(0.7, 0.7).reactorUnlocked).toBe(true);
    expect(computeErgodicVaultState(2, 2, 1.8).effectiveVaultFloor).toBe(1.8);
  });

  it("analyzes a warmed market and keeps the volatility outputs finite", () => {
    const ticks = makeTicks(Array.from({ length: 40 }, (_, index) => 1000 + (index % 2 === 0 ? 0.1 : -0.1)));
    const node = analyzeBossMarketNode(ticks, "1HZ100V");

    expect(node.ready).toBe(true);
    expect(node.samples).toBe(40);
    expect(Number.isFinite(node.sigmaBaseline)).toBe(true);
    expect(Number.isFinite(node.sigmaShrunk)).toBe(true);
    expect(Number.isFinite(node.fastRho)).toBe(true);
  });

  it("updates only the selected Thompson arm and summarizes settled outcomes", () => {
    const initial = makeInitialBanditState();
    const updated = updateBanditPosterior(initial, "dispersion_entangler", 0.6);
    const summary = computeBossSessionSummary([0.6, -0.2, 0]);

    expect(updated.dispersion_entangler.wins).toBe(1);
    expect(updated.dispersion_entangler.alpha).toBeGreaterThan(initial.dispersion_entangler.alpha);
    expect(updated.orthogonal_eigen_lock).toEqual(initial.orthogonal_eigen_lock);
    expect(summary.netPnl).toBe(0.4);
    expect(summary.totalRounds).toBe(3);
    expect(summary.maxDrawdown).toBe(0.2);
  });
});
