import { useState, useEffect, useMemo, useRef } from "react";
import type { Account, DerivSession, SymbolInfo } from "@/deriv";
import {
  audit,
  initial,
  readLimits,
  codes,
  edge,
  example,
  planner,
  research,
  stats,
  type Row,
  type Ticket,
} from "@/utils/targetMath";
import {
  publicSource,
  sample,
  scan,
  summarize,
  execute,
  sessionStop,
  wait,
} from "@/utils/targetRun";
import { decimalsForPip, digitForQuote } from "@/utils/combinatorialMeshMath";
type Props = {
  account?: Account;
  accounts: Account[];
  symbols: SymbolInfo[];
  session: DerivSession | null;
  balance: number | null;
  currency: string;
  onConnect: () => void;
  busy: { current: boolean };
  switchAccount: (s: string) => void;
};
const usd = (v: number, d = 2) =>
  (v < 0 ? "−" : "") + "$" + (Math.abs(v) / 100).toFixed(d);
const pct = (v: number) => (100 * v).toFixed(2) + "%";
const panel =
  "min-w-0 rounded-xl border border-line bg-panel p-4 sm:p-5 space-y-3";
const sub = "text-[11px] uppercase tracking-widest text-muted font-semibold";
const btn =
  "rounded-lg border border-slate-600 px-3 py-2 text-sm font-medium hover:border-teal-300 disabled:opacity-40";
const sel =
  "block mt-1 w-full rounded-lg border border-line bg-ink px-2 py-2 text-sm text-white";
const fallback = [
  "1HZ10V",
  "1HZ25V",
  "1HZ50V",
  "1HZ75V",
  "1HZ100V",
  "R_10",
  "R_25",
  "R_50",
  "R_75",
  "R_100",
];
const err = (e: unknown) => (e instanceof Error ? e.message : "Request failed");
function metric(label: string, value: string, detail: string) {
  return (
    <div className="min-w-0">
      <p className={sub}>{label}</p>
      <div className="text-xl font-semibold tabular-nums md:text-2xl">
        {value}
      </div>
      <p className="text-xs text-slate-400">{detail}</p>
    </div>
  );
}
function desc(a?: Ticket) {
  return a
    ? (a.code[0] === "U" ? "Under " : a.code[0] === "O" ? "Over " : "Match ") +
        a.code[1] +
        " · " +
        usd(a.cost)
    : "Stop";
}
function score(name: string, r: ReturnType<typeof stats>) {
  return (
    <tr className="border-t border-line" key={name}>
      <td className="py-2 text-left">{name}</td>
      <td>{r.n}</td>
      <td>{usd(r.net)}</td>
      <td>{usd(r.draw)}</td>
      <td>{r.minus ? (r.plus / r.minus).toFixed(2) : "—"}</td>
    </tr>
  );
}
export default function TargetRunPage(p: Props) {
  const { session, account, busy } = p;
  const real = account?.kind === "real";
  const [review, setReview] = useState<{
    ticket: Ticket;
    mean: number;
    resolve: (ok: boolean) => void;
  }>();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (review) dialog.current?.showModal();
  }, [review]);
  const live = useRef(p);
  live.current = p;

  const [stake, setStake] = useState("0.35"),
    [sl, setSl] = useState("0.70"),
    [tp, setTp] = useState("1.40");
  const [turns, setTurns] = useState(8),
    [budget, setBudget] = useState(10),
    [boost, setBoost] = useState(false);
  const [symbol, setSymbol] = useState("1HZ75V");
  const [snapshot, setSnapshot] = useState<{
    rows: Ticket[];
    at: number;
    account?: string;
    digits: number[];
  }>();
  const [running, setRunning] = useState(""),
    [message, setMessage] = useState("");
  const [outcome, setOutcome] = useState("");
  const [logNotice, setLogNotice] = useState("");
  const [logs, setLogs] = useState<Row[]>([]),
    [imports, setImports] = useState<ReturnType<typeof audit>[]>([]);
  const lock = "target16.unresolved." + account?.id;
  const [hold, setHold] = useState(() => {
    try {
      return localStorage.getItem(lock);
    } catch {
      return "Storage unavailable";
    }
  });
  const stop = useRef(false),
    alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    function warn(e: BeforeUnloadEvent) {
      if (busy.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    }
    window.addEventListener("beforeunload", warn);
    return () => {
      alive.current = false;
      stop.current = true;
      window.removeEventListener("beforeunload", warn);
    };
  }, [busy]);

  const checked = useMemo(
    () => readLimits(stake, sl, tp, turns, budget),
    [stake, sl, tp, turns, budget],
  );
  const invalid = typeof checked === "string" ? checked : "";
  const config = typeof checked === "string" ? initial : checked;
  const { unit, risk, goal } = config;
  const book = useMemo(
    () =>
      snapshot?.rows ?? example(unit).filter((a) => boost || a.cost === unit),
    [snapshot, unit, boost],
  );
  const result = useMemo(() => research(config, book), [config, book]);
  const stress = useMemo(
    () =>
      research(
        config,
        book
          .filter((a) => edge(a) <= 1e-10 && a.gross > a.cost + 1)
          .map((a) => ({ ...a, gross: a.gross - 1 })),
      ).root,
    [config, book],
  );
  const { root, policy, baseline } = result;
  const current = stats(logs.map((r) => r.net));

  const progress = current.net,
    left = turns - logs.length;
  const pick = policy(progress, left).pick;
  const terminal = sessionStop(config, progress, logs.length);
  const noPick = !pick ? result.noTrade(progress, left) : "";
  const frozen = !!running || logs.length > 0 || !!hold;
  const floor = risk + goal;
  const connected =
    session &&
    (account?.kind === "demo" || real) &&
    session.accountId === account.id &&
    account.currency === "USD" &&
    p.currency === "USD";

  const test = useMemo(() => {
    const random = sample(),
      digits = snapshot?.digits.length
        ? snapshot.digits
        : Array.from({ length: turns * 10000 }, random);
    return {
      history: !!snapshot?.digits.length,
      run: summarize(config, policy, digits),
      fixed: baseline
        ? summarize(config, planner(config, [baseline.t]), digits)
        : null,
    };
  }, [snapshot, config, policy, baseline, turns]);
  const choices = p.symbols.length
    ? p.symbols.filter((s) => s.family !== "step").map((s) => s.symbol)
    : fallback;

  function reset() {
    if (running || hold || busy.current) return;
    if (
      logs.length &&
      !window.confirm(
        "Reset this session? Export the CSV first if you need the results. This clears the trade log and restarts the limits.",
      )
    )
      return;
    setLogs([]);
    setOutcome("");
    setMessage("");
    setSnapshot(undefined);
  }
  function change() {
    setMessage("");
    setOutcome("");
    setSnapshot(undefined);
  }
  function active() {
    return alive.current && !stop.current;
  }
  const blocked =
    invalid ||
    (!choices.includes(symbol) ? "Select an available market." : "") ||
    (hold ? "Check the unresolved order below." : terminal);
  async function start(mode: "auto" | "once" | "scan") {
    if (
      busy.current ||
      invalid ||
      !choices.includes(symbol) ||
      hold ||
      terminal
    )
      return;
    const trade = mode !== "scan";
    if (trade && (!connected || !session || !account)) return;
    busy.current = true;
    stop.current = false;
    setRunning(mode);
    let final = "";
    function pauseHidden() {
      if (trade && real && document.hidden) {
        stop.current = true;
        dialog.current?.close("cancel");
        setMessage(
          "Paused because this page was hidden. Waiting for any open trade.",
        );
      }
    }
    document.addEventListener("visibilitychange", pauseHidden);
    try {
      if (trade && localStorage.getItem(lock))
        throw Error("Check the outstanding order in your Deriv statement.");
      if (
        trade &&
        (p.balance === null ||
          !Number.isFinite(p.balance) ||
          p.balance * 100 + 1e-7 < risk + progress)
      )
        throw Error("Your USD balance must cover the remaining loss budget.");
      let snap = snapshot;
      if (
        !trade ||
        !snap ||
        snap.account !== account?.id ||
        Date.now() - snap.at > 120000
      ) {
        const pub = session ? null : publicSource();
        const source = session ?? pub!;
        try {
          const rows = await scan(
            source,
            symbol,
            unit,
            (i) =>
              setMessage(
                "Checking prices · " +
                  i +
                  " of " +
                  codes.length * (boost ? 2 : 1) +
                  " on " +
                  symbol,
              ),
            active,
            boost,
          );
          const at = Date.now();
          let digits: number[] = [];
          const info = p.symbols.find((s) => s.symbol === symbol);
          if (info && session && !trade) {
            try {
              const ticks = await session.history(symbol, 5000, "ticks");
              const dec = decimalsForPip(info.pip);
              if (
                ticks.length >= turns &&
                ticks.every(
                  (t, i) =>
                    Number.isFinite(t.quote) &&
                    t.quote > 0 &&
                    t.epoch > 0 &&
                    (!i || t.epoch > ticks[i - 1].epoch),
                )
              )
                digits = ticks.map((t) => digitForQuote(t.quote, dec));
            } catch {
              digits = [];
            }
          }
          if (!active()) throw Error("Scan stopped.");
          snap = { rows, at, digits, account: account?.id };
          setSnapshot(snap);
        } finally {
          pub?.close();
        }
      }
      const fresh = research(config, snap.rows);
      const next = fresh.policy(progress, left);
      if (!next.pick) final = fresh.noTrade(progress, left);
      else if (!trade || !session) final = "Prices ready. No trades placed.";
      else {
        if (real) {
          if (!navigator.locks)
            throw Error(
              "Real trading needs a browser with Web Locks to prevent duplicate sessions.",
            );
          if (!active() || document.hidden)
            throw Error("Stopped before confirmation.");
          const ticket = next.pick;
          setMessage("Review the real-money order before continuing.");
          const approved = await new Promise<boolean>((resolve) =>
            setReview({ ticket, mean: next.mean - progress, resolve }),
          );
          if (!approved) {
            final = "Cancelled. No new order placed.";
            return;
          }
        }
        const submit = async () => {
          if (localStorage.getItem(lock))
            throw Error("Check the outstanding order in your Deriv statement.");
          if (!active() || (real && document.hidden))
            throw Error("Stopped before the next order.");
          return execute(
            config,
            symbol,
            fresh.policy,
            {
              desk: session,
              realApproval: real
                ? {
                    accountId: account.id,
                    single: mode === "once",
                    maxStake: boost ? 2 * unit : unit,
                  }
                : undefined,
              active,
              report: setMessage,
              sleep: wait,
              noTrade: fresh.noTrade,
              append: (r) => setLogs((old) => [...old, r]),
              guard: () => {
                const a = live.current;
                return {
                  kind: a.account?.kind ?? "",
                  id: a.account?.id ?? "",
                  balance: a.balance,
                  usd:
                    a.session === session &&
                    a.currency === "USD" &&
                    a.account?.currency === "USD",
                };
              },
              pending: (value) => {
                if (value) localStorage.setItem(lock, value);
                else localStorage.removeItem(lock);
                setHold(value);
              },
            },
            logs,
            mode === "once",
          );
        };
        final = real
          ? await navigator.locks.request(
              lock,
              { ifAvailable: true },
              (lease) =>
                lease
                  ? submit()
                  : Promise.resolve(
                      "Target Run is active in another tab for this account.",
                    ),
            )
          : await submit();
      }
    } catch (e) {
      final = err(e);
      if (final.includes("Quote changed")) setSnapshot(undefined);
    } finally {
      document.removeEventListener("visibilitychange", pauseHidden);
      busy.current = false;
      setRunning("");
      setMessage(final);
      if (trade) setOutcome(final);
    }
  }
  function exportLog() {
    const data = [
      "Timestamp,Source,Symbol,Contract,Stake,Gross,Net Ticket P&L,ID,Quote ms,Target,Loss budget,Max tickets,Cost limit %,Base stake,Boost,Session status",
      ...logs.map((r, i) =>
        [
          r.time,
          r.source,
          r.symbol,
          r.code,
          (r.ask / 100).toFixed(2),
          (r.gross / 100).toFixed(2),
          (r.net / 100).toFixed(2),
          r.id,
          r.latency,
          goal / 100,
          risk / 100,
          turns,
          budget,
          (unit / 100).toFixed(2),
          boost ? "on" : "off",
          i === logs.length - 1
            ? '"' +
              outcome
                .replace(/"/g, '""')
                .replace(/[\r\n]/g, " ")
                .replace(/^[=+@-]/, "") +
              '"'
            : "",
        ].join(","),
      ),
    ].join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([data], { type: "text/csv" }));
    a.download = "target-run-" + Date.now() + ".csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  const fee = -root.mean / floor;

  const hint = !connected
    ? "Connect a USD account to trade. You can preview prices without an account."
    : real
      ? "Review and confirm before any real trade or Auto Trade run. Keep this tab visible."
      : "Start Auto Trade scans prices, then trades until a limit or safety check stops it.";
  const editing = !!running || !!hold;
  return (
    <main className="mx-auto max-w-6xl space-y-4 p-3 text-sm text-slate-200 sm:p-6">
      <header className="flex items-center justify-between gap-2">
        <div>
          <p className={sub}>16 · One tick</p>
          <h2 className="text-2xl font-semibold text-white">Target Run</h2>
        </div>
        <span
          className={
            "rounded-full border px-3 py-1 text-xs " +
            (real
              ? "border-rose-500 text-rose-200"
              : "border-teal-800 text-teal-200")
          }
        >
          {!session || !account ? "Preview" : real ? "Real money" : "Demo"}
        </span>
      </header>
      {review && (
        <dialog
          ref={dialog}
          aria-labelledby="review-title"
          className="m-auto w-[92%] max-w-sm space-y-4 rounded-xl border border-rose-500 bg-panel p-5 text-sm text-slate-100 backdrop:bg-black/80"
          onClose={(e) => {
            review.resolve(e.currentTarget.returnValue === "approve");
            setReview(undefined);
          }}
        >
          <h3 id="review-title" className="font-bold text-lg text-rose-200">
            {running === "once" ? "One real trade" : "Real Auto Trade"}
          </h3>
          <p className="break-words">
            Account {account?.id} · USD · {symbol}
          </p>
          <p>
            Next trade · {desc(review.ticket)} for one tick. Gross payout if it
            wins · {usd(review.ticket.gross)}.
          </p>
          {running === "auto" && (
            <p>
              Up to {left} more trades without further confirmation. The
              contract can change each time. Base stake {usd(unit)}
              {boost
                ? ", up to " + usd(2 * unit) + " when covered by profits"
                : " fixed"}
              .
            </p>
          )}
          <p>
            Session P&amp;L {usd(progress)} · Stop loss −{usd(risk)} · Take
            profit +{usd(goal)}
          </p>
          <p className="text-rose-200">
            You can lose{" "}
            {usd(
              running === "once"
                ? review.ticket.cost
                : Math.min(risk + progress, left * unit * (boost ? 2 : 1)),
            )}{" "}
            from your current balance. These limits apply only to this session.
          </p>
          <p className="text-xs text-slate-300">
            Estimated net change from here with equally likely digits and
            unchanged prices ·{" "}
            {usd(
              running === "once"
                ? edge(review.ticket) * review.ticket.cost
                : review.mean,
              3,
            )}
            . No proven profit advantage.
          </p>
          <form method="dialog" className="grid gap-2">
            <button autoFocus className={btn} value="cancel">
              Cancel
            </button>
            <button className={btn + " bg-rose-700 text-white"} value="approve">
              {running === "once"
                ? "Confirm real trade"
                : "Confirm real Auto Trade"}
            </button>
          </form>
        </dialog>
      )}
      <div className="grid gap-3 lg:grid-cols-[1fr_1fr]">
        <section className={panel}>
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-semibold text-white">Trade setup</h3>
            {!session ? (
              <button className={btn} onClick={p.onConnect} disabled={editing}>
                Connect
              </button>
            ) : (
              <select
                aria-label="Account"
                className="max-w-[65%] rounded-lg bg-ink p-2"
                disabled={!!running}
                value={account?.id ?? ""}
                onChange={(e) => p.switchAccount(e.target.value)}
              >
                {p.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.kind.toUpperCase()} · {a.id} · {a.currency}
                  </option>
                ))}
              </select>
            )}
          </div>
          {real && (
            <p className="text-sm text-rose-200">
              Real money at risk. Stop loss and take profit apply to this
              session only. A reset starts new limits.
            </p>
          )}
          <fieldset disabled={frozen} className="grid grid-cols-2 gap-3">
            <label>
              Market
              <select
                className={sel}
                value={symbol}
                onChange={(e) => {
                  change();
                  setSymbol(e.target.value);
                }}
              >
                {!choices.includes(symbol) && (
                  <option disabled value={symbol}>
                    Select market
                  </option>
                )}
                {choices.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            {[
              { label: "Base stake", v: stake, set: setStake },
              { label: "Stop loss", v: sl, set: setSl },
              { label: "Take profit", v: tp, set: setTp },
            ].map(({ label, v, set }) => (
              <label key={label} className="min-w-0">
                {label} <span className="text-muted">USD</span>
                <input
                  className={sel + " font-mono tabular-nums"}
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  value={v}
                  onChange={(e) => {
                    change();
                    set(e.target.value);
                  }}
                />
              </label>
            ))}
          </fieldset>
          {invalid ? (
            <p className="text-rose-300" role="alert">
              {invalid}
            </p>
          ) : (
            <p className="text-xs leading-5 text-slate-300">
              {usd(unit)} per trade
              {boost ? " or " + usd(2 * unit) + " when profits cover it" : ""}.
              Stop at +{usd(goal)} profit or before the next loss could take you
              below −{usd(risk)}. Up to {turns} trades.
            </p>
          )}
          <details>
            <summary className="cursor-pointer text-teal-200">
              Advanced settings
            </summary>
            <fieldset
              disabled={frozen}
              className="mt-2 space-y-3 rounded-lg bg-ink p-3"
            >
              <label className="block">
                Maximum trades
                <select
                  className={sel}
                  value={turns}
                  onChange={(e) => {
                    change();
                    setTurns(+e.target.value);
                  }}
                >
                  {Array.from({ length: 20 }, (_, i) => (
                    <option key={i}>{i + 1}</option>
                  ))}
                </select>
              </label>
              <label className="block">
                Average loss filter
                <select
                  className={sel}
                  value={budget}
                  onChange={(e) => {
                    change();
                    setBudget(+e.target.value);
                  }}
                >
                  {[0, 2, 5, 10, 15, 20].map((n) => (
                    <option key={n} value={n}>
                      {n}% of stop loss
                    </option>
                  ))}
                </select>
              </label>
              <p className="text-xs text-muted">
                Limits the model’s average loss per session. It may stop before
                SL or TP. Zero usually prevents trading.
              </p>
              <label className="flex gap-2">
                <input
                  type="checkbox"
                  checked={boost}
                  onChange={(e) => {
                    change();
                    setBoost(e.target.checked);
                  }}
                />
                Allow double stake only if settled profit covers it
              </label>
            </fieldset>
          </details>
          {running ? (
            <button
              className={btn + " w-full bg-rose-700 font-bold text-white"}
              onClick={() => {
                stop.current = true;
                setMessage(
                  "Stopping. Any order already submitted must settle.",
                );
              }}
            >
              {running === "scan"
                ? "Stop scan"
                : running === "once"
                  ? "Stop after current trade"
                  : "Pause Auto Trade"}
            </button>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <button
                className={
                  btn +
                  " col-span-2 bg-teal-300 font-bold text-slate-950 disabled:bg-slate-500 disabled:text-white"
                }
                disabled={!connected || !!blocked}
                onClick={() => void start("auto")}
              >
                {real
                  ? "Review real"
                  : logs.length && !terminal
                    ? "Resume"
                    : "Start"}{" "}
                Auto Trade
              </button>
              <button
                className={btn + " text-amber-200"}
                disabled={!connected || !!blocked}
                onClick={() => void start("once")}
              >
                {real ? "Review one trade" : "Trade once"}
              </button>
              <button
                className={btn}
                disabled={!!blocked}
                onClick={() => void start("scan")}
              >
                Preview prices
              </button>
            </div>
          )}
          <p
            role="status"
            className="break-words text-sm leading-5 text-teal-100"
          >
            {running ? message : blocked || message || hint}
          </p>
          {!running && !blocked && message && (
            <p className="text-xs text-muted">{hint}</p>
          )}
          {hold && !running && (
            <div className="break-words text-amber-200">
              Unresolved · {hold}{" "}
              <button
                className={btn}
                onClick={() => {
                  if (
                    window.confirm(
                      "Have you verified your Deriv statement? This clears only the local lock. The order result will not be added to session totals.",
                    )
                  ) {
                    localStorage.removeItem(lock);
                    setHold(null);
                    setSnapshot(undefined);
                  }
                }}
              >
                Reconcile
              </button>
            </div>
          )}
        </section>
        <section className={panel}>
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-semibold text-white">Session</h3>
            <span className={sub}>
              {running === "auto"
                ? "Auto on"
                : running === "once"
                  ? "Single trade"
                  : running
                    ? "Scanning"
                    : terminal
                      ? "Finished"
                      : "Auto off"}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-3 rounded-lg bg-ink p-3">
            {metric("Net P&L", usd(current.net), "Settled trades only")}
            {metric(
              "Trades",
              current.n + " / " + turns,
              current.wins +
                " wins · " +
                logs.filter((r) => r.net < 0).length +
                " losses",
            )}
            {!invalid &&
              metric(
                "To target",
                usd(Math.max(0, goal - current.net)),
                "Remaining profit",
              )}
            {!invalid &&
              metric(
                "Loss room",
                usd(Math.max(0, risk + current.net)),
                "Until stop loss",
              )}
          </div>
          {logs.length > 0 && (
            <div className="max-h-44 overflow-auto">
              {[...logs].reverse().map((r) => (
                <div
                  className="flex flex-wrap justify-between gap-1 border-b border-line py-2 text-xs"
                  key={r.id}
                >
                  <span>{new Date(r.time).toLocaleTimeString()}</span>
                  <span>
                    {r.code} · {usd(r.ask)}
                  </span>
                  <b className={r.net >= 0 ? "text-teal-200" : "text-rose-300"}>
                    {usd(r.net)}
                  </b>
                </div>
              ))}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              className={btn}
              disabled={!logs.length || !!running}
              onClick={exportLog}
            >
              Export CSV
            </button>
            <button
              className={btn}
              onClick={reset}
              disabled={editing || !logs.length}
            >
              Reset session
            </button>
          </div>
          <p className="text-xs text-muted">
            {logs.length
              ? "Reset to edit limits. Export before switching accounts, leaving the page or resetting."
              : "Set your three amounts, then choose Auto Trade or one trade. Each trade waits for the last one to settle."}
          </p>
          {!invalid && !terminal && (
            <div className="space-y-2 border-t border-line pt-3">
              <h3 className={sub}>
                {snapshot
                  ? "Next decision"
                  : "Example only · no current prices"}
              </h3>
              <p className="text-xs text-muted">
                {snapshot
                  ? (snapshot.account ? "Account" : "Public") +
                    " quotes · " +
                    new Date(snapshot.at).toLocaleTimeString()
                  : "Illustrative payouts. Preview prices to update."}
              </p>
              <div className="text-2xl font-semibold text-teal-200">
                {desc(pick)}
              </div>
              {pick ? (
                <>
                  <p>
                    {pick.hits} winning digits · {usd(pick.gross)} gross ·{" "}
                    {pct(pick.cost / pick.gross)} break-even hit rate
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    {[true, false].map((win) => {
                      const after =
                        progress - pick.cost + (win ? pick.gross : 0);
                      const branch = policy(after, left - 1);
                      return (
                        <div
                          className="rounded-lg bg-ink p-3"
                          key={String(win)}
                        >
                          <div
                            className={
                              win ? "text-teal-300" : "text-orange-300"
                            }
                          >
                            {win ? "Win" : "Loss"} · {usd(after)}
                          </div>
                          <p className="my-2 font-semibold">
                            {after >= goal
                              ? "Target reached"
                              : sessionStop(config, after, turns - left + 1) ||
                                desc(branch.pick)}
                          </p>
                          <p className="text-xs text-muted">
                            {pct(branch.chance)} target chance from here
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </>
              ) : (
                <p>{noPick}</p>
              )}
            </div>
          )}
        </section>
      </div>
      {!invalid && (
        <details className="space-y-3">
          <summary className={btn}>
            Strategy math & replay · {snapshot ? "scanned" : "example"} prices
          </summary>
          <p>
            Full-session model from zero profit. It assumes independent, equally
            likely digits and unchanged prices. The strategy can lose money.
          </p>
          <section className="space-y-4 rounded-xl border border-teal-800 bg-gradient-to-br from-teal-950 to-panel p-5">
            <div className="grid grid-cols-2 gap-5 md:grid-cols-4">
              {metric(
                "Target chance",
                pct(root.chance),
                "Uniform digits · fixed quotes",
              )}
              {metric(
                "Target / risk",
                (goal / risk).toFixed(2) + " : 1",
                "+" + usd(goal) + " vs −" + usd(risk),
              )}
              {metric("Expected net", usd(root.mean, 3), "Per modeled sprint")}
              {metric(
                "Fixed ticket",
                baseline ? pct(baseline.result.chance) : "—",
                baseline ? desc(baseline.t) : "None within cost limit",
              )}
            </div>
            <div className="flex justify-between text-xs">
              <span>Where the theoretical ceiling goes</span>
              <span>{pct(risk / floor)} ceiling</span>
            </div>
            <div className="flex h-3 overflow-hidden rounded-full bg-ink">
              {[
                [root.chance, "bg-teal-300"],
                [Math.max(0, fee), "bg-orange-400"],
                [root.excess / floor, "bg-violet-400"],
                [root.residual / floor, "bg-slate-500"],
              ].map(([v, color]) => (
                <div
                  key={color}
                  className={String(color)}
                  style={{ width: ((Number(v) * floor) / risk) * 100 + "%" }}
                />
              ))}
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs tabular-nums">
              <span className="text-teal-300">Target {pct(root.chance)}</span>
              <span className="text-orange-300">
                Pricing cost {pct(Math.max(0, fee))}
              </span>
              <span className="text-violet-300">
                Overshoot {pct(root.excess / floor)}
              </span>
              <span className="text-slate-300">
                Unused risk on misses {pct(root.residual / floor)}
              </span>
            </div>
            <details>
              <summary className="cursor-pointer text-teal-200">
                Why a high win rate can still lose money
              </summary>
              <p className="mt-2">
                With uniform independent digits, every accepted ticket pays at
                most fair value. Even perfect switching cannot beat risk ÷ (risk
                + target). Every cent of expected loss, average overshoot on
                hits or unused budget on misses lowers that bound. These are
                unconditional averages across all paths. Stopping early can
                protect cash.
              </p>
              <p className="mt-2">
                The planner works backwards through each possible win and loss.
                It maximizes target probability, then tests a grid of penalties
                for expected loss, including stopping. It keeps a qualifying
                plan or a better qualifying fixed ticket. This is a model, not
                evidence of an edge. Skipping earns $0.
              </p>
            </details>
          </section>
          <div className="border-t border-line pt-3 text-sm">
            <span className="text-amber-200">One-cent stress test</span> · If
            every gross payout falls by $0.01, replanning gives{" "}
            {pct(stress.chance)} target probability and {usd(stress.mean, 3)}{" "}
            expected net.
          </div>
          <section className={panel}>
            <h3 className={sub}>
              03　
              {test.history
                ? "Past digits × current prices"
                : "Seeded uniform simulation"}{" "}
              · {test.run.count.toLocaleString()} sessions
            </h3>
            <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
              {metric(
                "Target hits",
                pct(test.run.hits / test.run.count),
                test.fixed
                  ? "Fixed " + pct(test.fixed.hits / test.fixed.count)
                  : "No fixed comparator",
              )}
              {metric(
                "Net / sprint",
                usd(test.run.sum / test.run.count, 3),
                "Worst " + usd(test.run.worst),
              )}
              {metric(
                "Profit factor",
                test.run.loss
                  ? (test.run.gain / test.run.loss).toFixed(3)
                  : "—",
                "Max drawdown " + usd(test.run.draw),
              )}
              {metric(
                "Mean log growth",
                pct(test.run.log),
                "Start each at " + usd(10 * risk),
              )}
            </div>
            {test.fixed && (
              <p>
                Fixed ticket comparison ·{" "}
                {usd(test.fixed.sum / test.fixed.count, 3)} per sprint · worst{" "}
                {usd(test.fixed.worst)} · max drawdown {usd(test.fixed.draw)}.
              </p>
            )}
            <p className="text-xs text-muted">
              Both plans start on identical non-overlapping windows. Fixed
              repeats one base ticket until success, exhaustion or an
              unreachable target. Drawdown measures the fall from peak gains and
              can exceed starting risk. Historical replay holds today’s prices
              constant. Neither replay includes execution delays or proves
              future returns.
            </p>
            <details>
              <summary className="cursor-pointer text-teal-200">
                Inspect all offers and assumptions
              </summary>
              <p className="my-2">
                Coverage assumes equally likely digits. M = Match, U = Under, O
                = Over. Sequential quotes can change. Positive modeled returns
                are excluded for pricing review. The unrestricted target chance
                within this model is {pct(result.loose.chance)}.
              </p>
              <table className="w-full text-right text-xs tabular-nums">
                <thead>
                  <tr>
                    <th>Code</th>
                    <th>Stake</th>
                    <th>Gross</th>
                    <th>Coverage</th>
                    <th>Mean ROI</th>
                  </tr>
                </thead>
                <tbody>
                  {book.map((a) => (
                    <tr className="border-t border-line" key={a.code + a.cost}>
                      <td>{a.code}</td>
                      <td>{usd(a.cost)}</td>
                      <td>{usd(a.gross)}</td>
                      <td>{a.hits * 10}%</td>
                      <td>{pct(edge(a))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          </section>
        </details>
      )}
      <section className={panel}>
        <h3 className={sub}>Compare strategy logs</h3>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[310px] text-right text-xs">
            <thead>
              <tr>
                <th className="text-left">Source</th>
                <th>Rows</th>
                <th>Net</th>
                <th>Max dip</th>
                <th>PF</th>
              </tr>
            </thead>
            <tbody>
              {score(real ? "Current real" : "Current demo", current)}
              {imports.map((r) => score(r.name, r))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-muted">
          Import Paroli Sniper, Quant Desk, Combinatorial Mesh or Target Run
          audit CSVs locally. One file per strategy, newest import replaces the
          previous one. Compare matching dates and budgets. A burst, round and
          ticket have different exposures.
        </p>
        <label className={btn + " inline-block cursor-pointer"}>
          Import logs
          <input
            type="file"
            multiple
            accept=".csv"
            className="sr-only"
            onChange={async (e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = "";
              try {
                for (const f of files) {
                  if (f.size > 3000000) throw Error("CSV exceeds 3 MB");
                  const r = audit(await f.text());
                  setImports((old) => [
                    ...old.filter((a) => a.name !== r.name),
                    r,
                  ]);
                }
                setLogNotice("Audit loaded");
              } catch (e) {
                setLogNotice(err(e));
              }
            }}
          />
        </label>
        <p>{logNotice}</p>
      </section>
    </main>
  );
}
