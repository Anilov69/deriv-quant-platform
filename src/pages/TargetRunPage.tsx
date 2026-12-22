import { useState, useEffect, useMemo, useRef } from "react";
import type { Account, DerivSession, SymbolInfo } from "@/deriv";
import {
  audit,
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
    : "Bank & stop";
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
  const live = useRef(p);
  live.current = p;
  const [unit, setUnit] = useState(35),
    [riskUnits, setRisk] = useState(2),
    [multiple, setMultiple] = useState(2),
    [turns, setTurns] = useState(8),
    [budget, setBudget] = useState(10);
  const [symbol, setSymbol] = useState("1HZ75V");
  const [snapshot, setSnapshot] = useState<{
    rows: Ticket[];
    at: number;
    account?: string;
    digits: number[];
  }>();
  const [running, setRunning] = useState(""),
    [message, setMessage] = useState(
      "Explore the example or scan current quotes.",
    );
  const [logs, setLogs] = useState<Row[]>([]),
    [imports, setImports] = useState<ReturnType<typeof audit>[]>([]);
  const [armed, setArmed] = useState(false);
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
  const config = useMemo(
    () => ({
      unit,
      risk: unit * riskUnits,
      goal: unit * riskUnits * multiple,
      turns,
      budget,
    }),
    [unit, riskUnits, multiple, turns, budget],
  );
  const { risk, goal } = config;
  const book = useMemo(() => snapshot?.rows ?? example(unit), [snapshot, unit]);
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
  const next = policy(current.net, turns - logs.length);
  const projected = running === "demo" ? next : root;
  const progress = running === "demo" ? current.net : 0;
  const left = running === "demo" ? turns - logs.length : turns;
  const pick = projected.pick;
  const floor = risk + goal;
  const demo =
    session &&
    account?.kind === "demo" &&
    session.accountId === account.id &&
    account.currency === "USD" &&
    p.currency === "USD";
  const own = demo && snapshot?.account === account.id;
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
    setLogs([]);
    setArmed(false);
    setMessage("Plan updated. Review the new odds.");
  }
  function active() {
    return alive.current && !stop.current;
  }
  async function task(mode: string, job: () => Promise<string>) {
    if (busy.current) return;
    busy.current = true;
    stop.current = false;
    setRunning(mode);
    setArmed(false);
    try {
      setMessage(await job());
    } catch (e) {
      setMessage(err(e));
    } finally {
      busy.current = false;
      setRunning("");
    }
  }
  function refresh() {
    void task("scan", async () => {
      setSnapshot(undefined);
      if (!choices.includes(symbol)) throw Error("Choose an available market.");
      const pub = session ? null : publicSource();
      const source = session ?? pub!;
      try {
        const rows = await scan(
          source,
          symbol,
          unit,
          (i) =>
            setMessage(
              "Scanning " + i + " / " + codes.length * 2 + " · " + symbol,
            ),
          active,
        );
        const at = Date.now();
        let digits: number[] = [];
        const info = p.symbols.find((s) => s.symbol === symbol);
        if (info && session) {
          try {
            const ticks = await source.history(symbol, 5000, "ticks");
            const dec = decimalsForPip(info.pip);
            if (
              ticks.every(
                (t, i) =>
                  t.quote > 0 &&
                  Number.isFinite(t.quote) &&
                  t.epoch > 0 &&
                  (!i || t.epoch > ticks[i - 1].epoch),
              ) &&
              ticks.length >= 12
            )
              digits = ticks.map((t) => digitForQuote(t.quote, dec));
          } catch {
            digits = [];
          }
        }
        if (!active()) return "Scan stopped";
        setSnapshot({ rows, at, account: account?.id, digits });
        return (
          "Scan complete · " +
          (digits.length
            ? digits.length + " past digits"
            : "simulated replay only")
        );
      } finally {
        pub?.close();
      }
    });
  }
  function launch() {
    if (!session || !own || !snapshot || !armed || hold || !root.pick) return;
    void task("demo", async () => {
      if (Date.now() - snapshot.at > 120000)
        throw Error("Scan again. Prices are over two minutes old.");
      if (localStorage.getItem(lock))
        throw Error("Check outstanding contract first.");
      setLogs([]);
      return execute(config, symbol, policy, {
        desk: session,
        active,
        report: setMessage,
        sleep: wait,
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
      });
    });
  }
  function exportLog() {
    const data = [
      "Timestamp,Source,Symbol,Contract,Stake,Gross,Net Ticket P&L,ID,Quote ms,Target,Loss budget,Max tickets,Cost limit %",
      ...logs.map((r) =>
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
  return (
    <main className="mx-auto max-w-6xl space-y-4 p-3 text-sm text-slate-200 sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className={sub}>16 / Strategy desk　•　One tick</div>
          <h2 className="text-3xl font-semibold tracking-tight text-white">
            Target Run
          </h2>
        </div>
        <div className="rounded-full border border-amber-400/40 bg-amber-300/5 px-3 py-1 text-xs text-amber-200">
          {snapshot
            ? (snapshot.account ? "Account" : "Public") +
              " quotes · " +
              symbol +
              " · " +
              new Date(snapshot.at).toLocaleTimeString()
            : "Illustrative prices · offline"}
        </div>
      </header>
      <section className="space-y-4 rounded-xl border border-teal-800 bg-gradient-to-br from-teal-950 to-panel p-5">
        <div className="grid grid-cols-2 gap-5 md:grid-cols-4">
          {metric(
            "Target chance",
            pct(root.chance),
            "Uniform digits · fixed quotes",
          )}
          {metric(
            "Target / risk",
            multiple + " : 1",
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
            With uniform independent digits, every accepted ticket pays at most
            fair value. Even perfect switching cannot beat risk ÷ (risk +
            target). Every cent of expected loss, average overshoot on hits or
            unused budget on misses lowers that bound. These are unconditional
            averages across all paths. Stopping early can protect cash.
          </p>
          <p className="mt-2">
            The planner works backwards through each possible win and loss. It
            maximizes target probability, then tests a grid of penalties for
            expected loss, including stopping. It keeps a qualifying plan or a
            better qualifying fixed ticket. This is a model, not evidence of an
            edge. Skipping earns $0.
          </p>
        </details>
      </section>
      <div className="grid gap-4 lg:grid-cols-[0.9fr_1.2fr]">
        <section className={panel}>
          <h3 className={sub}>01　Session limits</h3>
          <fieldset disabled={!!running} className="space-y-3">
            {session && (
              <select
                aria-label="Account"
                className={sel}
                value={account?.id ?? ""}
                onChange={(e) => p.switchAccount(e.target.value)}
              >
                {p.accounts.map((a) => (
                  <option value={a.id} key={a.id}>
                    {a.kind.toUpperCase()} · {a.id} · {a.currency}
                  </option>
                ))}
              </select>
            )}
            <div className="grid grid-cols-2 gap-3">
              <label>
                Market
                <select
                  className={sel}
                  value={symbol}
                  onChange={(e) => {
                    reset();
                    setSymbol(e.target.value);
                    setSnapshot(undefined);
                  }}
                >
                  {!choices.includes(symbol) && (
                    <option disabled value={symbol}>
                      Select a market
                    </option>
                  )}
                  {choices.map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
              </label>
              <label>
                Base ticket
                <select
                  className={sel}
                  value={unit}
                  onChange={(e) => {
                    reset();
                    setUnit(+e.target.value);
                    setSnapshot(undefined);
                  }}
                >
                  {[35, 50, 100].map((v) => (
                    <option key={v} value={v}>
                      {usd(v)}
                    </option>
                  ))}
                </select>
              </label>
              {[
                {
                  name: "Maximum loss",
                  v: riskUnits,
                  vals: [1, 2, 3, 4],
                  change: setRisk,
                  fmt: (n: number) => usd(n * unit),
                },
                {
                  name: "Profit target",
                  v: multiple,
                  vals: [1, 2, 3, 4],
                  change: setMultiple,
                  fmt: (n: number) => usd(n * risk) + " · " + n + "R",
                },
                {
                  name: "Max tickets",
                  v: turns,
                  vals: [4, 6, 8, 10, 12],
                  change: setTurns,
                  fmt: String,
                },
                {
                  name: "Mean loss limit",
                  v: budget,
                  vals: [0, 2, 5, 10, 15, 20],
                  change: setBudget,
                  fmt: (n: number) => n + "% of risk",
                },
              ].map((s) => (
                <label key={s.name}>
                  {s.name}
                  <select
                    className={sel}
                    value={s.v}
                    onChange={(e) => {
                      reset();
                      s.change(+e.target.value);
                    }}
                  >
                    {s.vals.map((v) => (
                      <option key={v} value={v}>
                        {s.fmt(v)}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
            <p className="text-xs text-slate-400">
              Mean loss limit applies at the start across modeled outcomes. One
              sprint can lose {usd(risk)}. Twice the base is available only when
              settled profit covers that entire ticket.
            </p>
            <button className={btn + " w-full"} onClick={refresh}>
              Scan 34 quotes · {session ? "account" : "public"}
            </button>
          </fieldset>
          <p role="status" className="text-amber-200">
            {message}
          </p>
          {running && (
            <button
              className={btn + " text-rose-300"}
              onClick={() => {
                stop.current = true;
                setMessage(
                  "Stopping after outstanding requests and any purchased ticket settle.",
                );
              }}
            >
              Stop {running}
            </button>
          )}
        </section>
        <section className={panel}>
          <h3 className={sub}>
            02　{running === "demo" ? "Current decision" : "Opening decision"}
          </h3>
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
                  const after = progress - pick.cost + (win ? pick.gross : 0);
                  const branch = policy(after, left - 1);
                  return (
                    <div className="rounded-lg bg-ink p-3" key={String(win)}>
                      <div
                        className={win ? "text-teal-300" : "text-orange-300"}
                      >
                        {win ? "Win" : "Loss"} · {usd(after)}
                      </div>
                      <p className="my-2 font-semibold">
                        {after >= goal ? "Target reached" : desc(branch.pick)}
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
            <p>There is no remaining action within this plan.</p>
          )}
          <p className="text-xs text-slate-400">
            One ticket at a time. The next contract follows settled profit and
            turns left. A price change ends the run. No loss recovery ladder.
          </p>
          <div className="border-t border-line pt-3 text-sm">
            <span className="text-amber-200">One-cent stress test</span> · If
            every gross payout falls by $0.01, replanning gives{" "}
            {pct(stress.chance)} target probability and {usd(stress.mean, 3)}{" "}
            expected net.
          </div>
          {!own ? (
            <p className="rounded-lg bg-ink p-3">
              {demo
                ? "Scan this demo account to enable execution."
                : "Use Connect and select a USD demo account to run the strategy. Real orders are disabled."}
            </p>
          ) : (
            <>
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  checked={armed}
                  disabled={!!running || !!hold || !root.pick}
                  onChange={(e) => setArmed(e.target.checked)}
                />
                Allow one automatic demo sprint of up to {turns} tickets,
                risking {usd(risk)} of virtual funds.
              </label>
              <button
                className={btn + " w-full bg-teal-300 font-bold text-slate-950"}
                disabled={!armed || !!running || !!hold || !root.pick}
                onClick={launch}
              >
                Start demo sprint
              </button>
            </>
          )}
          {hold && !running && (
            <div className="break-words text-amber-200">
              Unresolved · {hold}{" "}
              <button
                className={btn}
                onClick={() => {
                  if (
                    window.confirm(
                      "Have you verified the demo statement? This clears only the local lock.",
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
            test.run.loss ? (test.run.gain / test.run.loss).toFixed(3) : "—",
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
          Both plans start on identical non-overlapping windows. Fixed repeats
          one base ticket until success, exhaustion or an unreachable target.
          Drawdown measures the fall from peak gains and can exceed starting
          risk. Historical replay holds today’s prices constant. Neither replay
          includes execution delays or proves future returns.
        </p>
        <details>
          <summary className="cursor-pointer text-teal-200">
            Inspect all offers and assumptions
          </summary>
          <p className="my-2">
            Coverage assumes equally likely digits. M = Match, U = Under, O =
            Over. Sequential quotes can change. Positive modeled returns are
            excluded for pricing review. The unrestricted target chance within
            this model is {pct(result.loose.chance)}.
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
      <section className={panel}>
        <h3 className={sub}>04　Session results · actual logs only</h3>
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
              {score("Current demo", current)}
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
                setMessage("Audit loaded");
              } catch (e) {
                setMessage(err(e));
              }
            }}
          />
        </label>{" "}
        <button className={btn} disabled={!logs.length} onClick={exportLog}>
          Export demo CSV
        </button>
        {logs.map((r) => (
          <div className="flex flex-wrap gap-3 text-xs" key={r.id}>
            <span>{r.time}</span>
            <span>
              {r.code} · {usd(r.ask)}
            </span>
            <span>#{r.id}</span>
            <span>{usd(r.net)}</span>
          </div>
        ))}
        <p className="text-xs text-muted">
          Export before changing settings or starting another sprint. Session
          rows are held in this tab.
        </p>
      </section>
    </main>
  );
}
