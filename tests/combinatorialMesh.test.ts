import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Quote } from "@/deriv";
import App from "@/App";
import CombinatorialMeshPage from "@/pages/CombinatorialMeshPage";
import {
  COMBINATORIAL_SHIELDS,
  analyzeDigitProfile,
  buildCombinatorialAuditCsv,
  buildCombinatorialPlan,
  chooseDefaultShield,
  chooseEligibleSymbol,
  coldCooldownRemaining,
  estimateShieldHouseVig,
  matchLegStake,
  nextMartingaleState,
  rankMeshDigits,
  selectLowestVigShield,
  sessionCircuitBreaker,
  settleColdSymbolRound,
  shieldLegStake,
  updateTrailingProfitState,
} from "@/utils/combinatorialMeshMath";
import type { DigitProfile } from "@/utils/combinatorialMeshMath";

function makeProfile(frequencies: number[], droughts: number[]): DigitProfile {
  return {
    symbol: "1HZ100V",
    decimals: 2,
    samples: frequencies.reduce((sum, count) => sum + count, 0),
    latestDigit: 4,
    frequencies,
    ticksSinceLastSeen: droughts,
    recentDigits: [],
  };
}

function quote(ask: number, payout: number): Quote {
  return { id: "q", ask, payout };
}

const defaultProps = {
  sessionRef: { current: null },
  connected: false,
  symbols: [],
  accounts: [],
  accountId: "",
  accountKind: "unknown" as const,
  balance: null,
  currency: "USD",
  onConnect: () => undefined,
  onAccountChange: () => undefined,
  onNotice: () => undefined,
  bindContractListener: () => undefined,
  bindNavigationGuard: () => undefined,
};

describe("Page 13 Combinatorial Mesh SSR and public route", () => {
  it("renders the disconnected mobile-first command center", () => {
    const html = renderToStaticMarkup(createElement(CombinatorialMeshPage, defaultProps));
    expect(html).toContain("Page 13 · Combinatorial Mesh Hedge");
    expect(html).toContain("AUTO-EXEC: PAUSED");
    expect(html).toContain("Longest Drought · Contrarian");
    expect(html).toContain("<canvas");
  });

  it("adds a public Page 13 link without exposing the private Page 10 route in navigation", () => {
    const html = renderToStaticMarkup(createElement(App));
    expect(html).toContain('href="#/combinatorial-mesh"');
    expect(html).toContain("Combinatorial Mesh");
    expect(html).not.toContain("op-mt5-7x9k");
  });
});

describe("Combinatorial digit selection and overlap lock", () => {
  const profile = makeProfile([1, 2, 3, 4, 5, 6, 9, 8, 7, 5], [0, 1, 2, 3, 4, 5, 6, 20, 12, 4]);

  it.each([3, 4, 5] as const)("builds %s distinct Match contracts and one Shield with every Match overlapping", (matchCount) => {
    const shield = COMBINATORIAL_SHIELDS.find((option) => option.key === "UNDER8")!;
    const digits = rankMeshDigits(profile, "hot", shield.coveredDigits).slice(0, matchCount);
    const plan = buildCombinatorialPlan({
      symbol: "1HZ100V",
      matchCount,
      matchDigits: digits,
      shield,
      matchStake: 0.35,
      shieldStake: 0.35,
      doubleJackpotLock: true,
    });

    expect(plan.legs).toHaveLength(matchCount + 1);
    expect(plan.legs.filter((leg) => leg.role === "match")).toHaveLength(matchCount);
    expect(plan.legs.at(-1)).toMatchObject({ role: "shield", contract: "DIGITUNDER", barrier: "8", stake: 0.35 });
    expect(plan.matchDigits.every((digit) => shield.coveredDigits.includes(digit))).toBe(true);
    expect(plan.totalOutlay).toBeCloseTo((matchCount + 1) * 0.35, 2);
  });

  it("switches from highest-frequency picks to highest-drought picks in contrarian mode", () => {
    expect(rankMeshDigits(profile, "hot")[0]).toBe(6);
    expect(rankMeshDigits(profile, "longest-drought")[0]).toBe(7);
    const distinct = makeProfile([1, 2, 3, 4, 5, 9, 8, 1, 6, 7], [2, 3, 4, 5, 6, 7, 8, 9, 25, 1]);
    expect(rankMeshDigits(distinct, "hot")[0]).toBe(5);
    expect(rankMeshDigits(distinct, "longest-drought")[0]).toBe(8);

    const splitZone = makeProfile([1, 1, 1, 1, 1, 1, 1, 1, 1, 50], [50, 2, 2, 2, 2, 2, 2, 2, 2, 1]);
    const hotSetup = chooseDefaultShield(splitZone, "hot", 3, true);
    const contrarianSetup = chooseDefaultShield(splitZone, "longest-drought", 3, true);
    expect(hotSetup.matchDigits).toContain(9);
    expect(hotSetup.shield.contract).toBe("DIGITOVER");
    expect(contrarianSetup.matchDigits).toContain(0);
    expect(contrarianSetup.shield.contract).toBe("DIGITUNDER");
  });

  it("keeps exact per-digit rolling frequencies and ticks-since-last-seen values", () => {
    const analyzed = analyzeDigitProfile("1HZ100V", [100.01, 100.12, 100.01, 100.35], 2);
    expect(analyzed.frequencies[1]).toBe(2);
    expect(analyzed.frequencies[2]).toBe(1);
    expect(analyzed.ticksSinceLastSeen[1]).toBe(1);
    expect(analyzed.ticksSinceLastSeen[6]).toBe(4);
  });
});

describe("Independent strategy math", () => {
  it("applies martingale multiplier, step cap, and immediate reset on the first winning round", () => {
    expect(nextMartingaleState({ step: 0 }, -0.5, true, 3)).toEqual({ step: 1 });
    expect(nextMartingaleState({ step: 2 }, -1, true, 3)).toEqual({ step: 3 });
    expect(nextMartingaleState({ step: 3 }, -1, true, 3)).toEqual({ step: 3 });
    expect(nextMartingaleState({ step: 3 }, 0.01, true, 3)).toEqual({ step: 0 });
    expect(nextMartingaleState({ step: 2 }, -1, false, 3)).toEqual({ step: 0 });
    expect(matchLegStake(0.35, true, 1.5, 2)).toBe(0.79);
    expect(matchLegStake(0.2, false, 2, 3)).toBe(0.35);
  });

  it("calculates proportional Shields and selects the lowest estimated-vig live quote", () => {
    expect(shieldLegStake(3, 0.35, 0.35, false)).toBe(0.35);
    expect(shieldLegStake(3, 0.35, 0.35, true)).toBe(1.42);
    expect(shieldLegStake(5, 0.35, 0.35, true)).toBe(2.36);

    const lowerVig = quote(0.35, 0.49);
    const higherVig = quote(0.35, 0.42);
    expect(estimateShieldHouseVig(lowerVig, 70)).toBeCloseTo(0.02, 6);
    const selected = selectLowestVigShield(
      new Map([["UNDER7", lowerVig], ["OVER1", higherVig]]),
      ["UNDER7", "OVER1"],
    );
    expect(selected?.key).toBe("UNDER7");
  });

  it("benches a symbol for six completed rounds after four consecutive losses and rotates selection", () => {
    let ledger = new Map<string, { consecutiveLosses: number; cooldownRoundsRemaining: number }>();
    ledger = settleColdSymbolRound(ledger, "1HZ100V", -0.35, true);
    ledger = settleColdSymbolRound(ledger, "1HZ100V", -0.35, true);
    ledger = settleColdSymbolRound(ledger, "1HZ100V", -0.35, true);
    expect(ledger.get("1HZ100V")?.consecutiveLosses).toBe(3);
    ledger = settleColdSymbolRound(ledger, "1HZ100V", -0.35, true);
    expect(coldCooldownRemaining(ledger, "1HZ100V")).toBe(6);
    expect(chooseEligibleSymbol(["1HZ100V", "1HZ50V"], ledger, true, new Map([["1HZ100V", 100], ["1HZ50V", 10]]))).toBe("1HZ50V");
    for (let round = 0; round < 6; round += 1) ledger = settleColdSymbolRound(ledger, "1HZ50V", 0.1, true);
    expect(coldCooldownRemaining(ledger, "1HZ100V")).toBe(0);
    expect(settleColdSymbolRound(ledger, "1HZ50V", -0.1, false).size).toBe(0);
  });

  it("triggers the 40% giveback floor after session profit reaches $2.50 and enforces SL/TP", () => {
    const crossed = updateTrailingProfitState({ peakPnl: 0, armed: false, triggered: false }, 2.5);
    expect(crossed).toEqual({ peakPnl: 2.5, armed: true, triggered: false });
    expect(updateTrailingProfitState(crossed, 1.6).triggered).toBe(false);
    expect(updateTrailingProfitState(crossed, 1.5).triggered).toBe(true);
    expect(sessionCircuitBreaker(-2.45, 2.45, 2.8)).toBe("stop-loss");
    expect(sessionCircuitBreaker(2.8, 2.45, 2.8)).toBe("take-profit");
    expect(sessionCircuitBreaker(0, 2.45, 2.8)).toBeNull();
  });

  it("exports the requested audit columns and safely escapes CSV fields", () => {
    expect(buildCombinatorialAuditCsv([])).toBe("Timestamp,Mesh Mode,Symbol,Active Mesh Legs,Settled Digit,Jackpot Hits,Total Outlay,Net Round P&L");
    const csv = buildCombinatorialAuditCsv([{
      timestamp: "2026-12-02T04:30:00Z",
      mode: "Hot, 3 Match",
      symbol: "1HZ100V",
      activeLegs: "MATCH 1, MATCH 2",
      settledDigit: 4,
      jackpotHits: 0,
      totalOutlay: 1.4,
      netRoundPnl: -0.35,
    }]);
    expect(csv).toContain('"Hot, 3 Match"');
    expect(csv).toContain('"MATCH 1, MATCH 2"');
  });
});
