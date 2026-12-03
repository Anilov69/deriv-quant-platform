import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Account, SymbolInfo } from "@/deriv";
import { DerivSession } from "@/deriv";
import App from "@/App";
import Page14MultiplierRiskPage from "@/pages/Page14MultiplierRiskPage";
import {
  PAGE14_DEFAULTS,
  approvePage14Risk,
  computePage14Signal,
  multiplierExitAmounts,
  runPage14Backtest,
  updatePage14RiskState,
} from "@/utils/page14MultiplierMath";

class MockMultiplierSocket {
  static OPEN = 1;
  static instances: MockMultiplierSocket[] = [];
  readonly url: string;
  readyState = MockMultiplierSocket.OPEN;
  sent: Record<string, unknown>[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockMultiplierSocket.instances.push(this);
    queueMicrotask(() => this.onopen?.());
  }

  send(raw: string): void {
    const request = JSON.parse(raw) as Record<string, unknown>;
    this.sent.push(request);
    const reqId = request.req_id;
    const message = request.portfolio
      ? { portfolio: { contracts: [{ contract_id: 501, underlying: "R_25", contract_type: "MULTUP", multiplier: 100, buy_price: 1.5, payout: 3, current_spot: 100, date_start: 10, limit_order: { stop_loss: 1.5, take_profit: 2.4 } }] }, req_id: reqId }
      : request.proposal
        ? { msg_type: "proposal", proposal: { id: "mult-quote", ask_price: 1, payout: 1.6 }, req_id: reqId }
        : { msg_type: "ok", req_id: reqId };
    queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(message) }));
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }
}

describe("Page 14 multiplier proposal transport", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    MockMultiplierSocket.instances = [];
  });

  it("reuses the authenticated session socket and sends multiplier exits without duration fields", async () => {
    vi.stubGlobal("WebSocket", MockMultiplierSocket);
    vi.stubGlobal("fetch", async (input: RequestInfo | URL): Promise<Response> => {
      const url = String(input);
      const body = url.endsWith("/accounts")
        ? { data: [{ account_id: "VRTC123", currency: "USD", account_type: "demo", name: "Demo" }] }
        : { data: { url: "wss://test.invalid/otp" } };
      return new Response(JSON.stringify(body), { status: 200 });
    });

    const session = new DerivSession();
    await session.connect("existing-pat-token", "test-app");
    const socket = MockMultiplierSocket.instances[0];
    expect(await session.portfolio()).toEqual([{
      contractId: 501,
      symbol: "R_25",
      contractType: "MULTUP",
      multiplier: 100,
      buyPrice: 1.5,
      payout: 3,
      currentSpot: 100,
      startedAt: 10,
      stopLoss: 1.5,
      takeProfit: 2.4,
    }]);
    expect(socket.sent.some((item) => item.portfolio === 1)).toBe(true);
    const quote = await session.quote({
      symbol: "R_25",
      contract: "MULTUP",
      stake: 1.5,
      currency: "USD",
      multiplier: 100,
      limitOrder: { takeProfit: 2.4, stopLoss: 1.5 },
    });

    const frame = socket.sent.find((item) => item.contract_type === "MULTUP");
    expect(quote.id).toBe("mult-quote");
    expect(frame).toMatchObject({
      proposal: 1,
      amount: 1.5,
      basis: "stake",
      currency: "USD",
      underlying_symbol: "R_25",
      multiplier: 100,
      limit_order: { take_profit: 2.4, stop_loss: 1.5 },
    });
    expect(frame).not.toHaveProperty("duration");
    expect(frame).not.toHaveProperty("duration_unit");
    expect(socket.sent.some((item) => item.authorize !== undefined)).toBe(false);
    session.disconnect();
  });
});

describe("Page 14 indicators and fixed-fractional risk", () => {
  it("finds normalized EMA trend direction and rejects a flat series", () => {
    const upTicks = Array.from({ length: 120 }, (_, index) => ({ epoch: index, quote: 100 + index * 0.1 }));
    const downTicks = Array.from({ length: 120 }, (_, index) => ({ epoch: index, quote: 100 - index * 0.1 }));
    const flatTicks = Array.from({ length: 120 }, (_, index) => ({ epoch: index, quote: 100 }));

    expect(computePage14Signal("R_25", upTicks).direction).toBe("MULTUP");
    expect(computePage14Signal("R_25", downTicks).direction).toBe("MULTDOWN");
    expect(computePage14Signal("R_25", flatTicks).direction).toBeNull();
  });

  it("sizes risk at equity × 1.5%, rejects venue minimums above budget, and enforces breakers", () => {
    const state = { sessionStartEquity: 1000, dayStartEquity: 1000, currentEquity: 1000, consecutiveLosses: 0, killed: false };
    const approved = approvePage14Risk({ equity: 1000, minimumStake: 10, state });
    expect(approved.approved).toBe(true);
    expect(approved.stake).toBe(15);
    expect(approvePage14Risk({ equity: 1000, minimumStake: 16, state }).approved).toBe(false);
    expect(approvePage14Risk({ equity: 920, minimumStake: 1, state: { ...state, currentEquity: 920 } }).reason).toContain("Daily loss");
    expect(approvePage14Risk({ equity: 500, minimumStake: 1, state: { ...state, currentEquity: 500 } }).reason).toContain("equity floor");
    expect(approvePage14Risk({ equity: 1000, minimumStake: 1, state: { ...state, consecutiveLosses: 5 } }).reason).toContain("Consecutive-loss");
    expect(approvePage14Risk({ equity: 1000, minimumStake: 1, state: { ...state, killed: true } }).approved).toBe(false);
    expect(updatePage14RiskState(state, -1).consecutiveLosses).toBe(1);
    expect(updatePage14RiskState({ ...state, consecutiveLosses: 4 }, 0.01).consecutiveLosses).toBe(0);
  });

  it("maps price ATR exits to currency limits and caps stop loss at stake", () => {
    const exits = multiplierExitAmounts({ spot: 100, atr: 1, stake: 15, multiplier: 100 });
    expect(exits.stopLoss).toBe(15);
    expect(exits.takeProfit).toBe(24);
    expect(exits.takeProfit / exits.stopLoss).toBeCloseTo(1.6, 6);
    expect(multiplierExitAmounts({ spot: 100, atr: 0.01, stake: 15, multiplier: 30 }).stopLoss).toBe(0.05);
  });

  it("backtests chronologically with conservative costs and returns a closed Go/No-Go report", () => {
    const ticks = Array.from({ length: 800 }, (_, index) => ({
      epoch: index,
      quote: 100 + Math.sin(index / 4) * 0.2 + index * 0.002,
    }));
    const report = runPage14Backtest({ symbol: "R_10", ticks, pipSize: 0.01, config: PAGE14_DEFAULTS });
    expect(report.sampleCount).toBe(800);
    expect(typeof report.goNoGo).toBe("boolean");
    expect(report.trades.every((trade) => trade.exitIndex > trade.entryIndex)).toBe(true);
    expect(report.reasons.length === 0).toBe(report.goNoGo);
  });
});

describe("Page 14 route and dashboard render", () => {
  const symbols: SymbolInfo[] = ["R_10", "R_25"].map((symbol) => ({
    symbol,
    name: symbol,
    pip: 0.01,
    family: "continuous",
  }));
  const accounts: Account[] = [{ id: "VRTC123", currency: "USD", kind: "demo", label: "Demo" }];
  const props = {
    sessionRef: { current: null },
    connected: false,
    symbols,
    accounts,
    accountId: "VRTC123",
    accountKind: "demo" as const,
    balance: 13,
    currency: "USD",
    onConnect: () => undefined,
    onAccountChange: () => undefined,
    onNotice: () => undefined,
    bindContractListener: () => undefined,
    bindNavigationGuard: () => undefined,
  };

  it("renders paused, with the risk validation gate and live P&L panel", () => {
    const html = renderToStaticMarkup(createElement(Page14MultiplierRiskPage, props));
    expect(html).toContain("Page 14 · ATR Multiplier Risk Engine");
    expect(html).toContain("AUTO-EXEC: PAUSED");
    expect(html).toContain("Out-of-Sample Validation Gate");
    expect(html).toContain("Real gate: every enabled market GO + 1,000 closed Demo trades.");
  });

  it("registers the public Page 14 navigation hash", () => {
    vi.stubGlobal("window", { location: { hash: "#/" } });
    const html = renderToStaticMarkup(createElement(App));
    vi.unstubAllGlobals();
    expect(html).toContain('href="#/page-14-multiplier-risk"');
    expect(html).toContain("Multiplier Risk");
  });
});
