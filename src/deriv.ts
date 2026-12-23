/**
 * Deriv transport, written for the New Options API.
 *
 * Handshake: GET accounts -> POST otp -> new WebSocket(url).
 * The OTP request must carry no body and no Content-Type; the socket is
 * already authenticated, so no "authorize" frame is ever sent.
 */

export type Family = "continuous" | "jump" | "step";
export type Status = "idle" | "connecting" | "live" | "error";

export const REST_BASE = "https://api.derivws.com";
const REQUEST_TIMEOUT_MS = 15000;
const WS_TIMEOUT_MS = 12000;

export interface Account {
  id: string;
  currency: string;
  kind: "demo" | "real";
  label: string;
}

export interface SymbolInfo {
  symbol: string;
  name: string;
  pip: number;
  family: Family;
}

export interface Tick {
  epoch: number;
  quote: number;
}

export interface Quote {
  id: string;
  ask: number;
  payout: number;
  /** Optional server tick used to price a time-sensitive bundle. */
  spotTime?: number;
  spot?: number;
}

export interface QuoteRequest {
  symbol: string;
  contract: string;
  barrier?: string;
  barrier2?: string;
  /** Omit duration for multiplier proposals; tick contracts specify it explicitly. */
  duration?: number;
  /** Defaults to ticks when duration is supplied. */
  durationUnit?: "t" | "s" | "m";
  stake: number;
  currency: string;
  multiplier?: number;
  limitOrder?: { takeProfit?: number; stopLoss?: number };
}

export interface AccumulatorQuoteRequest {
  symbol: string;
  stake: number;
  currency: string;
  growthRate: number;
  takeProfit: number;
}

export interface Contract {
  id: number;
  symbol: string;
  contractType: string;
  stake: number;
  payout: number;
  status: string;
  profit: number;
}

export interface PortfolioContract {
  contractId: number;
  symbol: string;
  contractType: string;
  multiplier: number;
  buyPrice: number;
  payout: number;
  currentSpot: number;
  startedAt: number;
  stopLoss: number;
  takeProfit: number;
}

/** A normalized entry from Deriv's contracts_for capability response. */
export interface ContractOffer {
  contractType: string;
  contractCategory: string;
  minContractDuration: string;
  maxContractDuration: string;
  expiryType: string;
  barrier: string | null;
  barrierChoices?: string[];
  defaultStake: number;
  minContractStake?: number;
  pipSize: number;
  underlyingSymbol: string;
}

export class DerivError extends Error {
  readonly code: string;
  readonly http: number;

  constructor(code: string, message: string, http = 0) {
    super(message);
    this.name = "DerivError";
    this.code = code;
    this.http = http;
  }
}

export function familyOf(symbol: string): Family | null {
  if (/^stpRNG[0-9]*$/i.test(symbol)) return "step";
  if (/^JD[0-9]+$/.test(symbol)) return "jump";
  if (/^(R_[0-9]+|1HZ[0-9]+V)$/.test(symbol)) return "continuous";
  return null;
}

export function validAppId(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value.trim());
}

function num(value: unknown, fallback = 0): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

async function rest(path: string, token: string, appId: string, method: "GET" | "POST"): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(REST_BASE + path, {
      method,
      headers: {
        Authorization: "Bearer " + token,
        "Deriv-App-ID": appId,
        Accept: "application/json",
      },
      signal: controller.signal,
    });
    const text = await response.text();
    let body: any = {};
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = { message: text.slice(0, 160) };
      }
    }
    if (!response.ok) {
      const message = typeof body?.message === "string" ? body.message : "HTTP " + response.status;
      throw new DerivError(
        response.status === 401 ? "Unauthorized" : "Http" + response.status,
        response.status === 401 ? "Deriv rejected the token or App ID (401)." : message,
        response.status,
      );
    }
    return body;
  } catch (error) {
    if (error instanceof DerivError) throw error;
    if ((error as Error)?.name === "AbortError") throw new DerivError("Timeout", "Deriv did not answer in time.");
    throw new DerivError("Network", "Could not reach Deriv. Check your connection.");
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Deriv's documented WebSocket budget is 360 proposal-class calls a minute,
 * shared with proposal_open_contract and buy. That is an average of 6/s, but a
 * burst of proposals is rejected long before the average is reached, which is
 * exactly what an unpaced ladder refresh does. Every proposal therefore goes
 * through one serialised queue with a floor interval, and a RateLimit answer
 * parks the queue instead of retrying.
 */
export const PROPOSAL_SPACING_MS = 320;
const RATE_LIMIT_PAUSE_MS = 5000;

export function isRateLimit(error: unknown): boolean {
  return error instanceof Error && /rate[\s-]?limit/i.test(error.message);
}

export class DerivSession {
  status: Status = "idle";
  accountId = "";
  onStatus: ((status: Status, detail: string) => void) | null = null;
  onTick: ((tick: Tick) => void) | null = null;
  onTickFor: ((symbol: string, tick: Tick) => void) | null = null;
  /** Additive broadcast for pages that watch several symbols at once. */
  onTickAny: ((symbol: string, tick: Tick) => void) | null = null;
  onSymbols: ((symbols: SymbolInfo[]) => void) | null = null;
  onBalance: ((balance: number, currency: string) => void) | null = null;
  onContract: ((contract: any) => void) | null = null;
  onError: ((message: string) => void) | null = null;

  private socket: WebSocket | null = null;
  private pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  private sequence = 1;
  private tickSubscription: string | null = null;
  private tickSubscriptionSymbol = "";
  private tickSymbols = new Map<string, string>();
  private tickRequests = new Map<number, { symbol: string; legacy: boolean }>();
  private ping: ReturnType<typeof setInterval> | undefined;
  private token = "";
  private appId = "";
  private closing = false;
  private connectionVersion = 0;
  private proposalChain: Promise<unknown> = Promise.resolve();
  private lastProposalAt = 0;
  private proposalPausedUntil = 0;

  get live(): boolean {
    return this.status === "live";
  }

  private setStatus(status: Status, detail: string): void {
    this.status = status;
    this.onStatus?.(status, detail);
  }

  async connect(token: string, appId: string): Promise<Account[]> {
    this.token = token.trim();
    this.appId = appId.trim();
    this.setStatus("connecting", "Requesting accounts from Deriv...");
    const body = await rest("/trading/v1/options/accounts", this.token, this.appId, "GET");
    const rows: any[] = Array.isArray(body?.data) ? body.data : [];
    const accounts: Account[] = rows
      .map((row) => ({
        id: String(row?.account_id ?? ""),
        currency: String(row?.currency ?? "USD"),
        kind: String(row?.account_type ?? "").trim().toLowerCase() === "demo" ? ("demo" as const) : ("real" as const),
        label: String(row?.name ?? row?.account_type ?? "Account"),
      }))
      .filter((account) => account.id.length > 0);
    if (accounts.length === 0) throw new DerivError("NoAccount", "This token has no Options accounts.");
    const chosen = accounts.find((account) => account.kind === "demo") ?? accounts[0];
    await this.openFor(chosen.id);
    return accounts;
  }

  async switchTo(accountId: string): Promise<void> {
    this.closeSocket();
    await this.openFor(accountId);
  }

  private async openFor(accountId: string): Promise<void> {
    const version = ++this.connectionVersion;
    this.accountId = accountId;
    const path = "/trading/v1/options/accounts/" + encodeURIComponent(accountId) + "/otp";
    const body = await rest(path, this.token, this.appId, "POST");
    // A slower reply for the previous selection must never replace the active socket.
    if (version !== this.connectionVersion)
      throw new DerivError("AccountChanged", "Account changed during connection.");
    const url = String(body?.data?.url ?? "");
    if (!/^wss:\/\//i.test(url)) throw new DerivError("NoOtp", "Deriv did not return a socket URL for this account.");
    await this.openSocket(url);
  }

  private openSocket(url: string): Promise<void> {
    this.setStatus("connecting", "Opening the single-use OTP socket...");
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      this.socket = socket;
      this.closing = false;
      let settled = false;
      socket.onopen = () => {
        settled = true;
        this.setStatus("live", "Live via OTP socket");
        this.startPing();
        resolve();
      };
      socket.onerror = () => {
        if (!settled) {
          settled = true;
          this.setStatus("error", "The Deriv socket failed to open.");
          reject(new DerivError("Socket", "The Deriv socket failed to open."));
        }
      };
      socket.onclose = () => {
        if (!settled) {
          settled = true;
          this.setStatus("error", "The Deriv socket closed during setup.");
          reject(new DerivError("Socket", "The Deriv socket closed during setup."));
          return;
        }
        if (!this.closing) this.setStatus("idle", "Socket closed");
      };
      socket.onmessage = (event) => this.handleMessage(String((event as MessageEvent).data));
    });
  }

  private handleMessage(raw: string): void {
    let message: any;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    const reqId = typeof message?.req_id === "number" ? (message.req_id as number) : undefined;

    if (message.error) {
      const text = String(message.error.message ?? "Deriv rejected the request.");
      if (reqId !== undefined && this.pending.has(reqId)) {
        const entry = this.pending.get(reqId)!;
        this.pending.delete(reqId);
        this.tickRequests.delete(reqId);
        entry.reject(new DerivError(String(message.error.code ?? "ApiError"), text));
        return;
      }
      if (message.msg_type !== "tick") this.onError?.(text);
      return;
    }

    if (message.msg_type === "tick" && message.tick) {
      // The first frame of a ticks subscription carries the req_id too, so the
      // awaiting caller still needs resolving below.
      const tick = { epoch: num(message.tick.epoch), quote: num(message.tick.quote) };
      const reqId = num(message.req_id, 0);
      const requested = reqId ? this.tickRequests.get(reqId) : undefined;
      const subscriptionId = String(message.subscription?.id ?? "");
      if (requested && subscriptionId) {
        if (requested.legacy) {
          this.tickSubscription = subscriptionId;
          this.tickSubscriptionSymbol = requested.symbol;
        } else {
          this.tickSymbols.set(subscriptionId, requested.symbol);
        }
      }
      const owner = subscriptionId ? this.tickSymbols.get(subscriptionId) : undefined;
      const legacy = !owner && subscriptionId && subscriptionId === this.tickSubscription ? this.tickSubscriptionSymbol : "";
      const tickSymbol = String(message.tick.symbol ?? owner ?? legacy ?? "");
      if (tickSymbol) this.onTickAny?.(tickSymbol, tick);
      if (owner) this.onTickFor?.(owner, tick);
      else this.onTick?.(tick);
    }

    if (message.msg_type === "balance" && message.balance) {
      this.onBalance?.(num(message.balance.balance), String(message.balance.currency ?? "USD"));
    }

    if (message.msg_type === "proposal_open_contract" && message.proposal_open_contract) {
      this.onContract?.(message.proposal_open_contract);
    }

    if (reqId !== undefined && this.pending.has(reqId)) {
      const entry = this.pending.get(reqId)!;
      this.pending.delete(reqId);
      this.tickRequests.delete(reqId);
      entry.resolve(message);
    }
  }

  private send(payload: Record<string, unknown>, tickRequest?: { symbol: string; legacy: boolean }): Promise<any> {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new DerivError("NotConnected", "Connect to Deriv first."));
    }
    const reqId = this.sequence++;
    if (tickRequest) this.tickRequests.set(reqId, tickRequest);
    return new Promise((resolve, reject) => {
      this.pending.set(reqId, { resolve, reject });
      socket.send(JSON.stringify({ ...payload, req_id: reqId }));
      setTimeout(() => {
        if (this.pending.has(reqId)) {
          this.pending.delete(reqId);
          this.tickRequests.delete(reqId);
          reject(new DerivError("Timeout", "Deriv did not answer in time."));
        }
      }, WS_TIMEOUT_MS);
    });
  }

  async loadSymbols(): Promise<SymbolInfo[]> {
    const message = await this.send({ active_symbols: "brief" });
    const rows: any[] = Array.isArray(message?.active_symbols) ? message.active_symbols : [];
    const symbols: SymbolInfo[] = [];
    for (const row of rows) {
      const symbol = String(row?.underlying_symbol ?? "");
      const family = familyOf(symbol);
      const pip = num(row?.pip_size, 0);
      if (!family || pip <= 0) continue;
      symbols.push({ symbol, name: String(row?.underlying_symbol_name ?? symbol), pip, family });
    }
    symbols.sort((a, b) => a.family.localeCompare(b.family) || a.symbol.localeCompare(b.symbol));
    this.onSymbols?.(symbols);
    return symbols;
  }

  async portfolio(): Promise<PortfolioContract[]> {
    const message = await this.send({ portfolio: 1 });
    const rows: unknown[] = Array.isArray(message?.portfolio?.contracts) ? message.portfolio.contracts : [];
    return rows.map((row) => {
      const item = typeof row === "object" && row !== null ? (row as Record<string, unknown>) : {};
      return {
        contractId: num(item.contract_id),
        symbol: String(item.underlying ?? item.underlying_symbol ?? item.symbol ?? ""),
        contractType: String(item.contract_type ?? "").toUpperCase(),
        multiplier: num(item.multiplier),
        buyPrice: num(item.buy_price),
        payout: num(item.payout),
        currentSpot: num(item.current_spot),
        startedAt: num(item.date_start),
        stopLoss: num((item.limit_order as Record<string, unknown> | undefined)?.stop_loss ?? item.stop_loss),
        takeProfit: num((item.limit_order as Record<string, unknown> | undefined)?.take_profit ?? item.take_profit),
      };
    }).filter((item) => item.contractId > 0);
  }

  async contractsFor(symbol: string): Promise<ContractOffer[]> {
    // Deriv rejects currency/product_type here. Send only the symbol.
    const message = await this.send({ contracts_for: symbol });
    const rows: unknown[] = Array.isArray(message?.contracts_for?.available) ? message.contracts_for.available : [];
    return rows.map((row) => {
      const item = typeof row === "object" && row !== null ? (row as Record<string, unknown>) : {};
      const barrier = item.barrier === null || item.barrier === undefined ? null : String(item.barrier);
      const rawChoices = Array.isArray(item.barrier_choices) ? item.barrier_choices : [];
      const barrierChoices = rawChoices.map((choice) => String(choice)).filter((choice) => choice.length > 0);
      return {
        contractType: String(item.contract_type ?? ""),
        contractCategory: String(item.contract_category ?? ""),
        minContractDuration: String(item.min_contract_duration ?? ""),
        maxContractDuration: String(item.max_contract_duration ?? ""),
        expiryType: String(item.expiry_type ?? ""),
        barrier,
        barrierChoices,
        defaultStake: num(item.default_stake),
        minContractStake: num(item.min_contract_stake),
        pipSize: num(item.pip_size),
        underlyingSymbol: String(item.underlying_symbol ?? symbol),
      };
    });
  }

  async history(symbol: string, count: number, style?: "ticks"): Promise<Tick[]> {
    const payload: Record<string, unknown> = { ticks_history: symbol, count, end: "latest" };
    if (style) payload.style = style;
    const message = await this.send(payload);
    const prices: any[] = Array.isArray(message?.history?.prices) ? message.history.prices : [];
    const times: any[] = Array.isArray(message?.history?.times) ? message.history.times : [];
    return prices.map((price, index) => ({ quote: num(price), epoch: num(times[index]) }));
  }

  async subscribeTicks(symbol: string): Promise<void> {
    if (this.tickSubscription) {
      try {
        await this.send({ forget: this.tickSubscription });
      } catch {
        /* the old subscription may already be gone */
      }
      this.tickSubscription = null;
    }
    const message = await this.send({ ticks: symbol, subscribe: 1 }, { symbol, legacy: true });
    this.tickSubscription = String(message?.subscription?.id ?? "");
    this.tickSubscriptionSymbol = symbol;
  }

  /**
   * A second, independent tick stream for a named page (the gap engine), so the
   * terminal's own subscription keeps its symbol. Returns the subscription id.
   */
  async subscribeTicksFor(symbol: string): Promise<string> {
    const message = await this.send({ ticks: symbol, subscribe: 1 }, { symbol, legacy: false });
    const id = String(message?.subscription?.id ?? "");
    if (id) this.tickSymbols.set(id, symbol);
    return id;
  }

  async forget(subscriptionId: string): Promise<void> {
    if (!subscriptionId) return;
    this.tickSymbols.delete(subscriptionId);
    try {
      await this.send({ forget: subscriptionId });
    } catch {
      /* the subscription may already be gone */
    }
  }

  async subscribeBalance(): Promise<void> {
    await this.send({ balance: 1, subscribe: 1 });
  }

  private proposalPayload(input: QuoteRequest): Record<string, unknown> {
    const payload: Record<string, unknown> = {
      proposal: 1,
      amount: input.stake,
      basis: "stake",
      contract_type: input.contract,
      currency: input.currency,
      underlying_symbol: input.symbol,
    };
    if (input.duration !== undefined) {
      payload.duration = input.duration;
      payload.duration_unit = input.durationUnit ?? "t";
    }
    if (input.barrier !== undefined) payload.barrier = input.barrier;
    if (input.barrier2 !== undefined) payload.barrier2 = input.barrier2;
    if (input.multiplier !== undefined) payload.multiplier = input.multiplier;
    if (input.limitOrder !== undefined) {
      const limitOrder: Record<string, number> = {};
      if (input.limitOrder.takeProfit !== undefined) limitOrder.take_profit = input.limitOrder.takeProfit;
      if (input.limitOrder.stopLoss !== undefined) limitOrder.stop_loss = input.limitOrder.stopLoss;
      if (Object.keys(limitOrder).length > 0) payload.limit_order = limitOrder;
    }
    return payload;
  }

  private toQuote(message: any): Quote {
    const proposal = message?.proposal;
    const ask = num(proposal?.ask_price);
    const payout = num(proposal?.payout);
    if (!proposal?.id || ask <= 0 || payout <= 0) throw new DerivError("NoQuote", "Deriv returned no usable quote.");
    return { id: String(proposal.id), ask, payout };
  }

  async quote(input: QuoteRequest): Promise<Quote> {
    return this.toQuote(await this.sendProposal(this.proposalPayload(input)));
  }

  async quoteAccumulator(input: AccumulatorQuoteRequest): Promise<Quote> {
    const payload: Record<string, unknown> = {
      proposal: 1,
      amount: input.stake,
      basis: "stake",
      contract_type: "ACCU",
      currency: input.currency,
      underlying_symbol: input.symbol,
      growth_rate: input.growthRate,
      limit_order: { take_profit: input.takeProfit },
    };
    // Intentionally no duration or duration_unit fields: Deriv rejects ACCU requests that include them.
    return this.toQuote(await this.sendProposal(payload));
  }

  /**
   * A simultaneous proposal burst for a hedged bundle. The single-quote path
   * paces proposals 320 ms apart for the ladder, but a K-leg DIGITMATCH hedge
   * must price on one tick, so these proposals are sent back to back (still
   * inside Deriv's 360/min budget) and the caller buys them in one Promise.all.
   */
  async quoteBundle(requests: QuoteRequest[], includeSpot = false): Promise<Quote[]> {
    if (requests.length === 0) return [];
    const wait = Math.max(this.proposalPausedUntil - Date.now(), 0);
    if (wait > 0) await new Promise<void>((resolve) => setTimeout(resolve, wait));
    this.lastProposalAt = Date.now();
    const messages = await Promise.all(
      requests.map(async (input) => {
        try {
          return await this.send(this.proposalPayload(input));
        } catch (error) {
          if (isRateLimit(error)) {
            this.proposalPausedUntil = Date.now() + RATE_LIMIT_PAUSE_MS;
            throw new DerivError("RateLimit", "Deriv rate-limited the K-leg proposal burst; pausing.", 0);
          }
          throw error;
        }
      }),
    );
    return messages.map((message) => {
      const quote = this.toQuote(message);
      if (includeSpot) {
        quote.spotTime = num(message.proposal.spot_time);
        quote.spot = num(message.proposal.spot);
      }
      return quote;
    });
  }

  private sendProposal(payload: Record<string, unknown>): Promise<any> {
    const run = this.proposalChain.then(async () => {
      const now = Date.now();
      const wait = Math.max(this.proposalPausedUntil - now, this.lastProposalAt + PROPOSAL_SPACING_MS - now, 0);
      if (wait > 0) await new Promise<void>((resolve) => setTimeout(resolve, wait));
      this.lastProposalAt = Date.now();
      try {
        return await this.send(payload);
      } catch (error) {
        if (isRateLimit(error)) {
          this.proposalPausedUntil = Date.now() + RATE_LIMIT_PAUSE_MS;
          throw new DerivError("RateLimit", "Deriv rate-limited proposals; pausing for a few seconds.", 0);
        }
        throw error;
      }
    });
    this.proposalChain = run.catch(() => undefined);
    return run;
  }

  async buy(id: string, price: number): Promise<number> {
    const message = await this.send({ buy: id, price });
    const contractId = num(message?.buy?.contract_id);
    if (!contractId) throw new DerivError("NoContract", "Deriv did not confirm the purchase.");
    return contractId;
  }

  async contractSnapshot(contractId: number): Promise<unknown> {
    const message = await this.send({ proposal_open_contract: 1, contract_id: contractId });
    return message?.proposal_open_contract;
  }

  async watch(contractId: number): Promise<string> {
    const message = await this.send({ proposal_open_contract: 1, contract_id: contractId, subscribe: 1 });
    return String(message?.subscription?.id ?? "");
  }

  /**
   * Market-sell an open contract. price: 0 asks Deriv for the executable bid;
   * the authoritative exit P&L still arrives through proposal_open_contract.
   */
  async sell(contractId: number, price = 0): Promise<void> {
    if (!Number.isFinite(contractId) || contractId <= 0) throw new DerivError("NoContract", "No open contract to sell.");
    await this.send({ sell: contractId, price: Math.max(0, price) });
  }

  disconnect(): void {
    this.closing = true;
    this.closeSocket();
    this.tickSubscription = null;
    this.tickSubscriptionSymbol = "";
    this.tickSymbols.clear();
    this.tickRequests.clear();
    this.setStatus("idle", "Disconnected");
  }

  private closeSocket(): void {
    this.connectionVersion++;
    if (this.ping !== undefined) {
      clearInterval(this.ping);
      this.ping = undefined;
    }
    const socket = this.socket;
    this.socket = null;
    this.tickSubscription = null;
    this.tickSubscriptionSymbol = "";
    this.tickSymbols.clear();
    this.tickRequests.clear();
    if (socket) {
      socket.onopen = null;
      socket.onerror = null;
      socket.onmessage = null;
      socket.onclose = null;
      try {
        socket.close(1000, "client");
      } catch {
        /* already closing */
      }
    }
    for (const entry of this.pending.values()) entry.reject(new DerivError("Closed", "The socket closed."));
    this.pending.clear();
  }

  private startPing(): void {
    if (this.ping !== undefined) clearInterval(this.ping);
    this.ping = setInterval(() => {
      try {
        this.send({ ping: 1 }).catch(() => undefined);
      } catch {
        /* ignore */
      }
    }, 25000);
  }
}
