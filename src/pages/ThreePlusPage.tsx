import { useEffect, useRef, useState } from "react";
import type { Account, DerivSession, SymbolInfo } from "@/deriv";
import { hundredths, type Basket } from "@/utils/genesis";
import { run, price, cash, model, type Row } from "@/utils/threePlus";
type Props = {
  account?: Account;
  accounts: Account[];
  symbols: SymbolInfo[];
  session: DerivSession | null;
  balance: number | null;
  currency: string;
  onConnect: () => void;
  switchAccount: (id: string) => void;
  busy: { current: boolean };
};
const panel = "rounded-2xl bg-panel border border-line p-4 space-y-4 min-w-0";
const button =
  "rounded-lg border border-slate-600 px-3 py-3 text-sm font-semibold hover:border-teal-300 disabled:opacity-40";
const field =
  "mt-1 block min-w-0 w-full rounded-lg border border-slate-700 bg-ink p-2.5 text-base text-slate-100";
const note = "text-xs text-slate-400 leading-5";
const tone = (n: number) =>
  n < 0 ? "text-rose-300" : n > 0 ? "text-teal-300" : "text-slate-200";
const wait = (n: number) => new Promise<void>((ok) => setTimeout(ok, n));
function read(key: string) {
  try {
    return localStorage.getItem(key) || "";
  } catch {
    return "Enable local storage to check unresolved orders.";
  }
}
export default function ThreePlusPage(props: Props) {
  const { account, accounts, session, symbols, currency, busy } = props;
  const latest = useRef(props);
  latest.current = props;
  const real = account?.kind === "real";
  const key = "threePlus.pending." + account?.id;
  const [pending, setPending] = useState(() => (account ? read(key) : ""));
  const markets = symbols.filter((s) => s.family !== "step");
  const [choice, select] = useState("");
  const symbol =
    markets.find((m) => m.symbol === choice)?.symbol ??
    markets.find((m) => m.symbol === "R_100")?.symbol ??
    markets[0]?.symbol ??
    "";
  const [mode, setMode] = useState(0);
  const [stop, setStop] = useState("3.12"),
    [take, setTake] = useState("2.00"),
    [limit, setLimit] = useState(real ? "1" : "5");
  const [action, setAction] = useState("");
  const [message, say] = useState("");
  const [history, setHistory] = useState<Row[]>([]);
  const [current, setCurrent] = useState<Row[]>([]);
  const [quote, setQuote] = useState<{
    basket: Basket;
    time: string;
    symbol: string;
    mode: number;
    session: DerivSession;
  } | null>(null);
  const active = useRef(false);
  const ready =
    !!session?.live &&
    !!account &&
    account.id === session.accountId &&
    currency === "USD" &&
    account.currency === "USD" &&
    !!symbol;
  const locked = !!action;
  const priced =
    ready &&
    quote?.symbol === symbol &&
    quote.mode === mode &&
    quote.session === session
      ? quote
      : null;
  const b = priced?.basket ?? model(mode);
  const sl = hundredths(stop),
    tp = hundredths(take),
    rounds = Number(limit);
  const invalid =
    sl < b.cost
      ? "Stop loss must cover at least " + cash(b.cost) + "."
      : tp < 1
        ? "Set a positive profit target."
        : !Number.isInteger(rounds) || rounds < 1 || rounds > 20
          ? "Use 1 to 20 rounds."
          : "";
  const net = current.reduce((s, r) => s + (r.net ?? 0), 0);
  function halt() {
    if (!active.current) return;
    active.current = false;
    say("Stopping. Any submitted orders still need to settle.");
  }
  useEffect(() => {
    function warn(e: BeforeUnloadEvent) {
      if (busy.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    }
    function hidden() {
      if (document.hidden) halt();
    }
    function sync(e: StorageEvent) {
      if (e.key === key) setPending(read(key));
    }
    window.addEventListener("beforeunload", warn);
    window.addEventListener("storage", sync);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      active.current = false;
      window.removeEventListener("beforeunload", warn);
      window.removeEventListener("storage", sync);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [key, busy]);
  useEffect(() => {
    if (!ready) halt();
  }, [ready]);
  async function withLock(task: () => Promise<void>) {
    if (!navigator.locks)
      throw Error(
        "Trading needs a browser with tab locks. Open this page directly in Chrome.",
      );
    await navigator.locks.request(key, { ifAvailable: true }, async (lock) => {
      if (!lock)
        throw Error("Another tab is already trading 3 + 1 on this account.");
      await task();
    });
  }
  async function begin(which: "quote" | "once" | "auto" | "resolve") {
    if (!session || !account || !ready || busy.current || document.hidden)
      return;
    busy.current = active.current = true;
    setAction(which);
    say("Checking account…");
    const valid = () =>
      active.current && !document.hidden && latest.current.session === session;
    const show = (basket: Basket) =>
      setQuote({
        basket,
        time: new Date().toLocaleTimeString(),
        symbol,
        mode,
        session,
      });
    const save = (value: string | null) => {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
      setPending(value ?? "");
    };
    try {
      if (which === "quote") {
        setQuote(null);
        const result = await price(session, symbol, mode);
        if (valid()) {
          show(result.basket);
          say("Prices checked. No orders placed.");
        } else say("Stopped.");
        return;
      }
      await withLock(async () => {
        if (which === "resolve") {
          if (
            window.confirm(
              "Have you checked both orders in your Deriv statement and confirmed that neither is open? Clearing this warning does not cancel orders.",
            )
          ) {
            save(null);
            say("Warning cleared. No new orders.");
          } else say("Check your statement before continuing.");
          return;
        }
        const prior = read(key);
        if (prior) {
          setPending(prior);
          throw Error("Resolve the previous round first.");
        }
        if (invalid) throw Error(invalid);
        let started = false;
        const result = await run(
          {
            symbol,
            mode,
            sl,
            tp,
            rounds: which === "once" ? 1 : rounds,
            account: account.id,
            kind: account.kind,
          },
          {
            desk: session,
            guard: () => latest.current,
            active: valid,
            approve: (text) => window.confirm(text),
            report: say,
            priced: show,
            save: (value) => {
              save(value);
              if (!started) {
                started = true;
                setCurrent([]);
              }
            },
            append: (r) => {
              setCurrent((h) => [...h, r]);
              setHistory((h) => [r, ...h].slice(0, 100));
            },
            sleep: wait,
          },
        );
        say(result);
      });
    } catch (e) {
      say(
        e instanceof Error ? e.message : "Stopped. Check your Deriv statement.",
      );
    } finally {
      busy.current = active.current = false;
      setAction("");
      setPending(read(key));
    }
  }
  const off = locked || !ready || !!invalid || !!pending;
  return (
    <main className="mx-auto max-w-5xl p-3 sm:p-6 space-y-4">
      <header className="flex justify-between items-center gap-2">
        <div>
          <div className="text-xs tracking-widest text-teal-300 font-semibold">
            18 / 3 + 1 · ONE TICK
          </div>
          <h2 className="text-xl sm:text-2xl font-semibold">
            Over 8 + Under 3
          </h2>
        </div>
        <strong
          className={
            "shrink-0 text-sm rounded-full border px-3 py-1 " +
            (real
              ? "text-rose-300 border-rose-500"
              : "text-teal-200 border-teal-700")
          }
        >
          {!session ? "Preview" : real ? "Real money" : "Demo"}
        </strong>
      </header>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <section className={panel}>
          <h3 className="font-semibold">Round setup</h3>
          {session && account ? (
            <div className="space-y-2">
              <label className={note}>
                Account
                <select
                  disabled={locked}
                  value={account.id}
                  onChange={(e) => props.switchAccount(e.target.value)}
                  className={field}
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.kind.toUpperCase()} · {a.id} · {a.currency}
                    </option>
                  ))}
                </select>
              </label>
              <label className={"block " + note}>
                Market
                <select
                  disabled={locked}
                  value={symbol}
                  onChange={(e) => {
                    select(e.target.value);
                    setQuote(null);
                    say("");
                  }}
                  className={field}
                >
                  {markets.map((m) => (
                    <option key={m.symbol} value={m.symbol}>
                      {m.name || m.symbol}
                    </option>
                  ))}
                </select>
              </label>
              {!ready && (
                <p className="text-amber-200 text-xs">
                  Select a USD account with an available digit market.
                </p>
              )}
            </div>
          ) : (
            <button
              onClick={props.onConnect}
              className={button + " w-full text-teal-200"}
            >
              Connect Deriv
            </button>
          )}
          <div className="grid grid-cols-2 gap-2">
            {["Standard", "Aggressive"].map((name, i) => (
              <button
                key={name}
                disabled={locked}
                className={
                  button +
                  (mode === i
                    ? " border-violet-300 bg-violet-400/10 text-violet-200"
                    : "")
                }
                aria-pressed={mode === i}
                onClick={() => {
                  setMode(i);
                  setQuote(null);
                  say("");
                }}
              >
                {name}
                <span className="block">{cash(model(i).cost)}</span>
              </button>
            ))}
          </div>
          <div className="rounded-xl border border-line p-3 space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <strong>Net per pair</strong>
              <span className="text-slate-400">
                {priced ? "Last quote · " + priced.time : "Example prices"}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1 text-center text-xs">
              {(
                [
                  ["Under 3", "0 1 2", 0],
                  ["Neither", "3–8", 3],
                  ["Over 8", "9", 9],
                ] as const
              ).map(([label, digits, digit]) => (
                <div key={label} className="rounded-lg bg-ink py-2">
                  <span className="text-slate-400">{label}</span>
                  <strong className="block text-base">{digits}</strong>
                  <span className={tone(b.net[digit])}>
                    {b.net[digit] > 0 ? "+" : ""}
                    {cash(b.net[digit])}
                  </span>
                </div>
              ))}
            </div>
            <p className={note}>
              Under 3 {cash(b.legs[0].cost)} + Over 8 {cash(b.legs[1].cost)}. On
              a shared tick, digits 3 through 8 lose both stakes. Separate
              orders can settle on different ticks.
            </p>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <label className={note}>
              Stop loss $
              <input
                inputMode="decimal"
                className={field}
                disabled={locked}
                value={stop}
                onChange={(e) => setStop(e.target.value)}
              />
            </label>
            <label className={note}>
              Take profit $
              <input
                inputMode="decimal"
                className={field}
                disabled={locked}
                value={take}
                onChange={(e) => setTake(e.target.value)}
              />
            </label>
            <label className={note}>
              Rounds
              <input
                inputMode="numeric"
                className={field}
                disabled={locked}
                value={limit}
                onChange={(e) => setLimit(e.target.value)}
              />
            </label>
          </div>
          <p className={note}>
            Each start resets the run limits. Two orders per round. Auto stops
            before another full loss could exceed your limit. Keep this tab
            visible.
          </p>
          <div className="rounded-xl bg-ink p-3 text-sm space-y-1">
            <div className="flex justify-between">
              <span>Risk per round</span>
              <strong>{cash(b.cost)}</strong>
            </div>
            <div className="flex justify-between">
              <span>
                {priced ? "Last quote · " + priced.time : "Example prices"} ·
                mean
              </span>
              <strong className={tone(b.sum)}>{cash(b.sum / 10, 3)}</strong>
            </div>
            <p className={note}>
              {b.sum < 0
                ? "Expected loss under equal digit odds."
                : "Uniform digit estimate only."}{" "}
              {b.minWin < b.loss || b.hits < 4
                ? "The original win target is not met."
                : ""}
            </p>
          </div>
          {real && (
            <p className="text-rose-200 text-sm">
              Real funds at risk. Review each run. Auto can place multiple pairs
              without asking again. Use demo for testing.
            </p>
          )}
          {invalid && (
            <p role="alert" className="text-amber-200 text-sm">
              {invalid}
            </p>
          )}
          {pending && !locked && (
            <div className="border border-amber-600 rounded-xl p-3 text-sm text-amber-200 space-y-2 break-words">
              <strong>Check your Deriv statement</strong>
              <p>{pending}</p>
              <button
                className={button}
                onClick={() => begin("resolve")}
                disabled={!ready}
              >
                I checked both orders
              </button>
            </div>
          )}
          {locked ? (
            <button
              className={button + " w-full bg-rose-950 text-rose-200"}
              onClick={halt}
            >
              Stop after pending orders
            </button>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <button
                className={button}
                disabled={off}
                onClick={() => begin("once")}
              >
                {real ? "Review real round" : "Trade once"}
              </button>
              <button
                className={
                  button +
                  " " +
                  (real
                    ? "text-rose-200 border-rose-400"
                    : "bg-teal-300 text-slate-950")
                }
                disabled={off}
                onClick={() => begin("auto")}
              >
                {real ? "Review real Auto Trade" : "Auto Trade"}
              </button>
            </div>
          )}
          <p role="status" className="text-sm text-slate-200 break-words">
            {message ||
              (!ready
                ? "Connect to test on a demo account."
                : "Ready. Both prices are checked before every round.")}
          </p>
          <div className="flex justify-between text-sm">
            <span>Last / current run · {current.length} rounds</span>
            <strong className={tone(net)}>
              {current.some((r) => r.net === null) ? "Incomplete" : cash(net)}
            </strong>
          </div>
        </section>
        <div className="space-y-4 min-w-0">
          <section className={panel}>
            <div className="flex items-center justify-between">
              <h3 className="font-semibold">Digit outcomes</h3>
              <button
                className={button + " text-xs"}
                disabled={locked || !ready}
                onClick={() => begin("quote")}
              >
                Check prices
              </button>
            </div>
            <p className={note}>
              {priced
                ? "Deriv snapshot · " + priced.symbol + " · " + priced.time
                : "Example prices only"}{" "}
              · gross payouts include stake.
            </p>
            {b.legs.map((l, i) => (
              <div key={l.code} className="flex justify-between text-sm">
                <span>
                  {i ? "Over 8" : "Under 3"} · {cash(l.cost)}
                </span>
                <strong>{cash(l.gross)} gross</strong>
              </div>
            ))}
            <div className="grid grid-cols-5 gap-1">
              {b.net.map((n, d) => (
                <div
                  key={d}
                  className={
                    "bg-ink rounded-lg text-center py-2 text-xs " + tone(n)
                  }
                >
                  <strong className="block text-base">{d}</strong>
                  {cash(n)}
                </div>
              ))}
            </div>
            <p className={note}>
              {b.hits}/10 digits make a profit assuming one shared exit tick.
              The two purchases can settle separately or only one may fill.
              Actual returns use Deriv’s settlement reports.
            </p>
          </section>
          <section className={panel}>
            <h3 className="font-semibold">Round history</h3>
            <p className={note}>
              Last 100 rounds on this page for this account. Leaving clears this
              view.
            </p>
            {!history.length && (
              <p className="text-sm text-slate-400">No rounds yet.</p>
            )}
            <div className="space-y-2 max-h-96 overflow-auto">
              {history.map((r, i) => (
                <article
                  key={r.time + i}
                  className="rounded-xl bg-ink p-3 text-xs space-y-2 break-words"
                >
                  <div className="flex justify-between">
                    <strong>
                      {r.symbol} · {new Date(r.time).toLocaleTimeString()}
                    </strong>
                    <strong className={tone(r.net ?? 0)}>
                      {r.net === null ? "Incomplete" : cash(r.net)}
                    </strong>
                  </div>
                  <p>
                    {r.timing} · {r.mode ? "Aggressive" : "Standard"} · mean{" "}
                    {cash(r.mean, 3)}
                  </p>
                  {r.legs.map((l, j) => (
                    <div key={j} className="text-slate-400">
                      {j ? "Over 8" : "Under 3"} ·{" "}
                      {l.id ? "#" + l.id : "Unconfirmed"} ·{" "}
                      {l.net === undefined ? "Check statement" : cash(l.net)}
                      {l.epoch
                        ? " · " + new Date(l.epoch * 1000).toLocaleTimeString()
                        : ""}
                    </div>
                  ))}
                </article>
              ))}
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}
