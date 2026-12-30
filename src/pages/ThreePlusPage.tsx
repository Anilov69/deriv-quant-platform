import { compare, percent, grade, eligible } from "@/utils/twinScan";
import { useEffect, useRef, useState } from "react";
import type { Account, DerivSession, SymbolInfo } from "@/deriv";
import { hundredths, type Basket } from "@/utils/genesis";
import { run, price, cash, model, type Row } from "@/utils/threePlus";
type Props = {
  twin?: boolean;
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
  const { twin, account, accounts, session, symbols, currency, busy } = props;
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
  const [mode, setMode] = useState(twin ? 3 : 0);
  const [amount, setAmount] = useState("0.35");
  const stake = hundredths(amount);
  const badStake = twin && (stake < 35 || stake > 10000);
  const lo = twin ? mode : 3,
    hi = twin ? 9 - mode : 8;
  const label = (m: number, i: number) =>
    i ? "Over " + (twin ? 9 - m : 8) : "Under " + (twin ? m : 3);

  const [stop, setStop] = useState(twin ? "2.10" : "3.12"),
    [take, setTake] = useState(twin ? "1.00" : "2.00"),
    [limit, setLimit] = useState(real ? "1" : "5");
  const [martingale, setMartingale] = useState(false);
  const [autoScan, setAutoScan] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scan, setScan] = useState<Awaited<ReturnType<typeof compare>> | null>(
    null,
  );
  useEffect(() => {
    setScan(null);
  }, [mode, stake, session]);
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
  const b = priced?.basket ?? model(mode, badStake ? 35 : stake);
  const sl = hundredths(stop),
    tp = hundredths(take),
    rounds = Number(limit);
  const invalid =
    martingale && stake > 5000
      ? "Maximum base stake is $50 per side with Martingale."
      : badStake
        ? "Enter $0.35 to $100 per side. Preview uses $0.35."
        : sl < b.cost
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
        throw Error(
          "Another tab is already trading a digit pair on this account.",
        );
      await task();
    });
  }
  async function begin(which: "scan" | "quote" | "once" | "auto" | "resolve") {
    if (!session || !account || !ready || busy.current || document.hidden)
      return;
    busy.current = active.current = true;
    setAction(which);
    say("Checking account…");
    const valid = () =>
      active.current && !document.hidden && latest.current.session === session;
    let selected = symbol;
    let demoFloor: number[] | undefined;
    async function scanMarkets() {
      setScanning(true);
      setScan(null);
      const results = await compare(
        session!,
        markets.map((m) => m.symbol),
        symbol,
        mode,
        stake,
        valid,
        say,
        wait,
      );
      if (!valid()) throw Error("Scan cancelled.");
      setScan(results);
      setScanning(false);
      const best = results.best;
      if (!best) throw Error("No eligible pairs. No orders placed.");
      if (!real) {
        selected = best.symbol;
        select(selected);
        setQuote({ ...best, mode, session: session! });
        demoFloor = best.basket.legs.map((l) => l.gross);
      }
      say(
        real
          ? "Compared prices only. Your real market is unchanged."
          : "Selected " + best.symbol + " for demo. No orders placed.",
      );
    }
    const show = (basket: Basket) =>
      setQuote({
        basket,
        time: new Date().toLocaleTimeString(),
        symbol: selected,
        mode,
        session,
      });
    const save = (value: string | null) => {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
      setPending(value ?? "");
    };
    try {
      if (which === "scan") {
        await scanMarkets();
        return;
      }
      if (which === "quote") {
        setQuote(null);
        const result = await price(session, symbol, mode, stake);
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
        if (which === "auto" && twin && !real && autoScan) await scanMarkets();
        let started = false;
        const result = await run(
          {
            symbol: selected,
            martingale: which === "auto" && martingale,
            demoFloor,
            mode,
            stake,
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
      setScanning(false);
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
            {twin ? "20 / ONE TICK" : "18 / 3 + 1 · ONE TICK"}
          </div>
          <h2 className="text-xl sm:text-2xl font-semibold">
            {twin ? "Twin Cover" : "Over 8 + Under 3"}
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
          {twin ? (
            <div className="space-y-3">
              <p className="text-sm text-slate-300">
                Choose how many digits to cover. Wider coverage usually pays
                less per win. Both orders use the same fixed stake.
              </p>
              <div className="grid grid-cols-3 gap-2">
                {[2, 3, 4].map((m) => (
                  <button
                    key={m}
                    disabled={locked}
                    aria-pressed={mode === m}
                    className={
                      button +
                      (mode === m
                        ? " border-amber-300 bg-amber-400/10 text-amber-200"
                        : "")
                    }
                    onClick={() => {
                      setMode(m);
                      setQuote(null);
                      say("");
                    }}
                  >
                    {2 * m} / 10
                    <span className="block mt-1 text-xs">
                      {m === 2 ? "Narrow" : m === 3 ? "Balanced" : "Wide"}
                    </span>
                  </button>
                ))}
              </div>
              <label className={"block " + note}>
                Stake per side $
                <input
                  className={field}
                  value={amount}
                  inputMode="decimal"
                  disabled={locked}
                  onChange={(e) => {
                    setAmount(e.target.value);
                    setQuote(null);
                    say("");
                  }}
                />
              </label>
            </div>
          ) : (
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
          )}
          {twin && (
            <section className="rounded-xl border border-sky-500/30 bg-sky-950/20 p-3 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <strong className="text-sm text-sky-200">Market scanner</strong>
                <button
                  disabled={locked || !ready || badStake}
                  className={button + " py-2 text-sky-100"}
                  onClick={() => begin("scan")}
                >
                  Scan prices
                </button>
              </div>
              <p className={note}>
                Compares up to six markets at your base stake.{" "}
                {real
                  ? "Quotes only. Pick your real market manually."
                  : "Selects the best eligible demo quote without buying."}{" "}
                Prices can change.
              </p>
              {!real && (
                <label className="flex gap-2 items-center text-sm">
                  <input
                    type="checkbox"
                    className="size-5 accent-sky-400"
                    checked={autoScan}
                    disabled={locked}
                    onChange={(e) => setAutoScan(e.target.checked)}
                  />
                  Scan once before demo Auto Trade
                </label>
              )}
              {scanning && (
                <button className={button + " w-full"} onClick={halt}>
                  {message} · Stop
                </button>
              )}
              {scan && (
                <>
                  <p className={note}>
                    Snapshot · estimated net return with equal digits. Even the
                    top quote can lose money.
                  </p>
                  {scan.rows.map(({ symbol: id, time, basket: x }, i) => (
                    <div
                      key={id}
                      className="border-t border-sky-800/40 pt-2 text-xs"
                    >
                      <div className="flex items-center justify-between">
                        <strong>
                          {i + 1}. {id}
                          {symbol === id ? " · selected" : ""}
                        </strong>
                        <strong className={tone(x.sum)}>
                          {percent(x).toFixed(2)}%
                        </strong>
                      </div>
                      <div className="mt-1 flex justify-between gap-1 text-slate-400">
                        <span>
                          {time} ·{" "}
                          {eligible(x, mode)
                            ? "Min win " + cash(x.minWin)
                            : "Blocked"}
                        </span>
                        <span>{grade(x)}</span>
                      </div>
                    </div>
                  ))}
                  {!!scan.missing.length && (
                    <p className={note}>
                      Unavailable · {scan.missing.join(", ")}
                    </p>
                  )}
                </>
              )}
            </section>
          )}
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
                  [label(mode, 0), "0–" + (lo - 1), 0],
                  ["Neither", lo + "–" + hi, lo],
                  [label(mode, 1), hi === 8 ? "9" : hi + 1 + "–9", 9],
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
              {label(mode, 0)} {cash(b.legs[0].cost)} + {label(mode, 1)}{" "}
              {cash(b.legs[1].cost)}. On a shared tick, digits {lo} through {hi}{" "}
              lose both stakes. Separate orders can settle on different ticks.
            </p>
          </div>
          {twin && (
            <div className="rounded-xl p-3 bg-amber-400/5 border border-amber-400/25 space-y-2">
              <div className="flex justify-between text-sm">
                <strong>Break-even win rate</strong>
                <strong className="text-amber-200">
                  {(
                    (200 * b.cost) /
                    (b.legs[0].gross + b.legs[1].gross)
                  ).toFixed(1)}
                  %
                </strong>
              </div>
              <p className={note}>
                Assuming equally likely digits and a shared exit, {b.hits * 10}%
                of outcomes profit.{" "}
                {b.hits === 2 * mode
                  ? "One loss takes " +
                    Math.ceil(b.cost / b.minWin) +
                    " wins at the smaller payout to recover."
                  : "Payout too low. Orders blocked."}
              </p>
              <p className={note}>
                Auto checks prices every round and stops if the estimated loss
                exceeds 10% of stake under equal odds. Doubled rounds are priced
                separately.
              </p>
              <button
                className={button + " w-full"}
                disabled={locked || !ready || badStake}
                onClick={() => begin("quote")}
              >
                Check prices only
              </button>
            </div>
          )}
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
          {twin && (
            <div
              className={
                "rounded-xl p-3 space-y-2 border " +
                (martingale ? "border-rose-500 bg-rose-950/30" : "border-line")
              }
            >
              <label className="flex items-center justify-between text-sm font-semibold">
                Martingale · Auto Trade only
                <input
                  type="checkbox"
                  role="switch"
                  className="size-5 accent-rose-500"
                  checked={martingale}
                  disabled={locked}
                  onChange={(e) => setMartingale(e.target.checked)}
                />
              </label>
              {martingale ? (
                <div className="text-sm text-rose-200 space-y-1">
                  <p>
                    After a loss, double once. Reset on a win. Stop after two
                    losses. The next run starts at base.
                  </p>
                  {!badStake && (
                    <p>
                      Base {cash(b.cost)} → doubled pair {cash(2 * b.cost)}. Two
                      losses cost {cash(3 * b.cost)}.
                    </p>
                  )}
                  <p>
                    A doubled win can still leave a loss. Doubling increases
                    risk and cannot fix negative odds.
                  </p>
                  {rounds < 2 && <p>One round selected. No doubling.</p>}
                  {sl < 3 * b.cost && (
                    <p>Your stop loss may prevent the doubled round.</p>
                  )}
                </div>
              ) : (
                <p className={note}>Off · fixed stake every round.</p>
              )}
            </div>
          )}
          <p className={note}>
            Each start resets the run limits. Two orders per round. Auto stops
            before another full loss could exceed your limit. Keep this tab
            visible.
          </p>
          <div className="rounded-xl bg-ink p-3 text-sm space-y-1">
            <div className="flex justify-between">
              <span>{martingale ? "Base risk" : "Risk per round"}</span>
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
              {twin
                ? "Model return " + ((b.sum * 10) / b.cost).toFixed(2) + "%."
                : b.minWin < b.loss || b.hits < 4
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
              {scanning ? "Cancel scan" : "Stop after pending orders"}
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
              {!twin && (
                <button
                  className={button + " text-xs"}
                  disabled={locked || !ready || !!badStake}
                  onClick={() => begin("quote")}
                >
                  Check prices
                </button>
              )}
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
                  {label(mode, i)} · {cash(l.cost)}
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
                      {r.symbol} {twin && r.cost ? cash(r.cost) : ""} ·{" "}
                      {new Date(r.time).toLocaleTimeString()}
                    </strong>
                    <strong className={tone(r.net ?? 0)}>
                      {r.net === null ? "Incomplete" : cash(r.net)}
                    </strong>
                  </div>
                  <p>
                    {r.timing} ·{" "}
                    {twin
                      ? 2 * r.mode + " / 10"
                      : r.mode
                        ? "Aggressive"
                        : "Standard"}{" "}
                    · mean {cash(r.mean, 3)}
                  </p>
                  {r.legs.map((l, j) => (
                    <div key={j} className="text-slate-400">
                      {label(r.mode, j)} · {l.id ? "#" + l.id : "Unconfirmed"} ·{" "}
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
