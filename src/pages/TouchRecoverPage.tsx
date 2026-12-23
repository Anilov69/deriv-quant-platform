import { useEffect, useRef, useState } from "react";
import type { Account, DerivSession, SymbolInfo } from "@/deriv";
import { hundredths } from "@/utils/genesis";
import { cash } from "@/utils/threePlus";
import {
  MARKET,
  WINDOWS,
  runRecover,
  problem,
  prices,
  outcomes,
  shape,
  type Progress,
  type Pay,
  type Round,
} from "@/utils/touchRecover";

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
const panel = "min-w-0 rounded-2xl border border-line bg-panel space-y-3 p-4";
const button =
  "rounded-xl border border-slate-600 px-3 py-3 font-semibold text-sm disabled:opacity-40 hover:border-sky-300";
const field =
  "block w-full rounded-lg border border-slate-700 bg-ink px-2 py-2.5 mt-1 text-base text-slate-100";
const note = "text-xs leading-5 text-slate-400";
const tone = (v: number) =>
  v < 0 ? "text-rose-300" : v > 0 ? "text-teal-300" : "text-slate-300";
const signed = (v: number) => (v > 0 ? "+" : "") + cash(v);
const wait = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));
const start: Progress = { windows: 0, flagged: 0, skipped: 0, seen: 0 };
function pendingText(key: string) {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "Browser storage is unavailable. Cannot check previous orders.";
  }
}
function download(history: Round[]) {
  const lines = [
    "mode,market,window,signalEpoch,priorPrices,travel,displacement,touchGrossCents,higherGrossCents,touchNetCents,higherNetCents,pairNetCents,touchEntryTime,higherEntryTime,touchSpot,higherSpot,touchExitTime,higherExitTime,timing",
  ];
  for (const {
    kind,
    signal: s,
    window: w,
    legs: [a, b],
    pay,
    net,
    timing,
  } of [...history].reverse()) {
    lines.push(
      [
        kind,
        MARKET,
        w,
        s.epoch,
        s.prior.join(" "),
        s.travel,
        s.drift,
        pay.touch,
        pay.higher,
        a.net,
        b.net,
        net,
        a.entry,
        b.entry,
        a.spot,
        b.spot,
        a.exit,
        b.exit,
        timing,
      ].join(","),
    );
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(
    new Blob([lines.join("\r\n")], { type: "text/csv" }),
  );
  link.download =
    "touch-recover-" + history[0].kind + "-" + Date.now() + ".csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}

function Payoffs({ pay, stamp }: { pay: Pay; stamp: string }) {
  return (
    <section className={panel}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">What pays?</h3>
        <span className={note}>{stamp}</span>
      </div>
      <p className={note}>
        Both contracts use the same market and a barrier 0.72 below entry. Gross
        payouts include stake.
      </p>
      <div className="grid grid-cols-2 gap-2">
        {["One Touch ↓", "Higher"].map((name, i) => (
          <div key={name} className="rounded-xl bg-ink p-3">
            <strong className="text-sm text-sky-200">{name}</strong>
            <p className={note}>{i ? "$0.35" : "$0.70"} stake</p>
            <div className="font-semibold">
              {cash(i ? pay.higher : pay.touch)}{" "}
              <span className={note}>gross</span>
            </div>
          </div>
        ))}
      </div>
      {outcomes(pay).map((v, i) => (
        <div
          className="flex justify-between items-center gap-2 text-sm"
          key={i}
        >
          <span>
            {
              [
                "Never touches",
                "Touches, ends at or below",
                "Touches, ends above",
              ][i]
            }
          </span>
          <strong className={tone(v)}>{signed(v)}</strong>
        </div>
      ))}
      <div className="border-t border-line pt-3 text-sm flex justify-between">
        <span>Both lose if misaligned</span>
        <strong className="text-rose-300">−$1.05</strong>
      </div>
      <p className={note}>
        The first three outcomes assume identical entries and coverage. Separate
        purchases may fill on different ticks or only one may fill.{" "}
        {shape(pay)
          ? "The touch-only profit covers the ordinary no-touch loss."
          : "The current quote fails the payoff rule."}{" "}
        This does not establish profitability.
      </p>
    </section>
  );
}
export default function TouchRecoverPage(props: Props) {
  const { session, account, accounts, symbols, currency, busy } = props;
  const latest = useRef(props);
  latest.current = props;
  const active = useRef(false);
  const real = account?.kind === "real";
  const ready =
    !!session?.live &&
    !!account &&
    account.id === session.accountId &&
    account.currency === "USD" &&
    currency === "USD" &&
    symbols.some((s) => s.symbol === MARKET);
  const key = "touchRecover.pending." + account?.id;
  const [pending, setPending] = useState(() =>
    account ? pendingText(key) : "",
  );
  const [sl, setSL] = useState("3.15"),
    [tp, setTP] = useState(real ? "2.00" : "5.00"),
    [limit, setLimit] = useState(real ? "1" : "10");
  const [action, setAction] = useState("");
  const [message, say] = useState("");
  const [snapshot, setSnapshot] = useState<{ pay: Pay; stamp: string } | null>(
    null,
  );
  const [stats, setStats] = useState<Progress>(start);
  const [history, setHistory] = useState<Round[]>([]);
  const [rows, setRows] = useState<Round[]>([]);
  const plan = {
    account: account?.id ?? "",
    kind: account?.kind ?? "demo",
    sl: hundredths(sl),
    tp: hundredths(tp),
    rounds: Number(limit),
  };
  const error = ready ? problem(plan) : "";
  const locked = !!action,
    scanning = action === "once" || action === "auto";
  const off = locked || !ready || !!pending || !!error;
  const s = stats.signal;
  const net = rows.reduce((n, r) => n + (r.net ?? 0), 0);
  function halt() {
    if (active.current) {
      active.current = false;
      say("Stopping. Submitted contracts will still settle.");
    }
  }
  useEffect(() => {
    const hide = () => {
      if (document.hidden) halt();
    };
    const sync = (e: StorageEvent) => {
      if (e.key === key) setPending(pendingText(key));
    };
    const warn = (e: BeforeUnloadEvent) => {
      if (busy.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("storage", sync);
    window.addEventListener("beforeunload", warn);
    return () => {
      active.current = false;
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("storage", sync);
      window.removeEventListener("beforeunload", warn);
    };
  }, [key, busy]);
  useEffect(() => {
    if (!ready) {
      halt();
      setSnapshot(null);
    }
  }, [ready, session]);
  async function begin(a: "once" | "auto" | "price" | "resolve") {
    if (!ready || !session || !account || busy.current || document.hidden)
      return;
    busy.current = active.current = true;
    setAction(a);
    say("Checking connection…");
    const valid = () =>
      active.current && !document.hidden && latest.current.session === session;
    const priced = (pay: Pay) =>
      setSnapshot({
        pay,
        stamp: "Last quote · " + new Date().toLocaleTimeString(),
      });
    const save = (value: string | null) => {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
      setPending(value ?? "");
    };
    try {
      if (a === "price") {
        setSnapshot(null);
        const { pay } = await prices(session);
        if (valid()) {
          priced(pay);
          say("Quotes received. No orders placed.");
        } else say("Stopped.");
        return;
      }
      if (!navigator.locks)
        throw Error(
          "Account locking unavailable. Open the page directly in Chrome.",
        );
      await navigator.locks.request(
        key,
        { ifAvailable: true },
        async (lock) => {
          if (!lock) throw Error("Touch & Recover is active in another tab.");
          if (!valid()) throw Error("Stopped.");
          if (a === "resolve") {
            if (
              window.confirm(
                "Have you checked both orders in the Deriv statement and verified neither is open? This clears the warning only.",
              )
            ) {
              save(null);
              say("Warning cleared. No new orders.");
            } else say("Verify the statement before restarting.");
            return;
          }
          if (pendingText(key))
            throw Error("Resolve the previous round before trading.");
          if (error) throw Error(error);
          const beginScan = () => {
            setRows([]);
            setStats(start);
          };
          if (!real) beginScan();
          const result = await runRecover(
            { ...plan, rounds: a === "once" ? 1 : plan.rounds },
            {
              desk: session,
              active: valid,
              guard: () => latest.current,
              priced,
              progress: setStats,
              approve: (text) => {
                if (!window.confirm(text)) return false;
                beginScan();
                return true;
              },
              report: say,
              save,
              sleep: wait,
              now: () => performance.now(),
              append: (r) => {
                setRows((h) => [...h, r]);
                setHistory((h) => [r, ...h].slice(0, 100));
              },
            },
          );
          say(result);
        },
      );
    } catch (e) {
      say(
        e instanceof Error ? e.message : "Stopped. Check the Deriv statement.",
      );
    } finally {
      busy.current = active.current = false;
      setAction("");
      setPending(pendingText(key));
    }
  }
  return (
    <main className="mx-auto max-w-5xl p-3 sm:p-6 space-y-4">
      <header className="flex items-center justify-between gap-2">
        <div>
          <div className="text-xs tracking-widest text-sky-300 font-semibold">
            19 / 1HZ75V · 8 TICKS
          </div>
          <h2 className="text-xl sm:text-2xl font-semibold">
            Touch &amp; Recover
          </h2>
        </div>
        <strong
          className={
            "rounded-full border text-xs px-3 py-2 " +
            (real
              ? "border-rose-400 text-rose-300"
              : "border-sky-500 text-sky-200")
          }
        >
          {!session || !account ? "Preview" : real ? "Real money" : "Demo"}
        </strong>
      </header>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <div className="space-y-4 min-w-0">
          <section className={panel}>
            <div className="flex items-center justify-between gap-3">
              <strong>Risk per round</strong>
              <strong className="text-lg">$1.05</strong>
            </div>
            <p className="text-sm text-slate-300">
              One Touch $0.70 + Higher $0.35. The largest win comes from a drop
              to the barrier followed by a recovery.
            </p>
            {session && account ? (
              <label className={"block " + note}>
                Account
                <select
                  aria-label="Account"
                  className={field}
                  disabled={locked}
                  value={account.id}
                  onChange={(e) => props.switchAccount(e.target.value)}
                >
                  {accounts.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.kind.toUpperCase()} · {x.id} · {x.currency}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <button
                className={button + " w-full text-sky-200"}
                onClick={props.onConnect}
              >
                Connect Deriv
              </button>
            )}
            {session && !ready && (
              <p className="text-sm text-amber-200">
                A connected USD account with 1HZ75V is required.
              </p>
            )}
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  ["Stop loss $", sl, setSL],
                  ["Take profit $", tp, setTP],
                  ["Rounds", limit, setLimit],
                ] as const
              ).map(([name, value, change]) => (
                <label className={note} key={name}>
                  {name}
                  <input
                    aria-label={name}
                    disabled={locked}
                    className={field}
                    inputMode={name === "Rounds" ? "numeric" : "decimal"}
                    value={value}
                    onChange={(e) => change(e.target.value)}
                  />
                </label>
              ))}
            </div>
            <p className={note}>
              Next signal buys one qualifying pair. Auto Trade buys up to your
              round limit. Each start resets limits and scans up to 30 windows
              (about five minutes). Keep this tab visible.
            </p>
            {real && (
              <p className="rounded-xl p-3 text-sm text-rose-200 bg-rose-500/10">
                Real money. A confirmed run can spend up to{" "}
                {error ? "the selected limit" : cash(plan.rounds * 105)} in
                total on Auto Trade. You can lose $1.05 on one pair. Use demo to
                test this unproven filter.
              </p>
            )}
            {error && (
              <p className="text-sm text-amber-200" role="alert">
                {error}
              </p>
            )}
            {pending && !locked && (
              <div className="border border-amber-700 rounded-xl p-3 space-y-2 text-amber-200 text-xs break-words">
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
                Stop{scanning ? " after pending orders" : ""}
              </button>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <button
                  className={button}
                  disabled={off}
                  onClick={() => begin("once")}
                >
                  {real ? "Review real signal" : "Next signal"}
                </button>
                <button
                  className={
                    button +
                    (real
                      ? " text-rose-200 border-rose-400"
                      : " bg-sky-300 text-slate-950")
                  }
                  disabled={off}
                  onClick={() => begin("auto")}
                >
                  {real ? "Review real Auto Trade" : "Auto Trade"}
                </button>
              </div>
            )}
            <p role="status" className="text-sm text-sky-100 break-words">
              {message ||
                (ready
                  ? "Ready. No orders until you start a run."
                  : "Connect to check prices or start a demo run.")}
            </p>
            <div className="flex justify-between gap-2 items-center">
              <span className={note}>
                Last / current run · {rows.length} rounds
              </span>
              <strong className={tone(net)}>
                {rows.some((r) => r.net === null) ? "Incomplete" : signed(net)}
              </strong>
            </div>
          </section>
          <section className={panel}>
            <div className="flex justify-between items-center">
              <h3 className="font-semibold">Signal check</h3>
              <span className={note}>
                {stats.windows} / {WINDOWS} windows
              </span>
            </div>
            <progress
              value={stats.windows}
              max={WINDOWS}
              className="w-full h-1.5 accent-sky-300"
              aria-label="Windows checked"
            />
            <div className="grid grid-cols-2 gap-2">
              {[
                ["Travel ≥ 2.16", s?.travel, s && s.travel >= 2.16],
                ["Drift ≤ 0.36", s?.drift, s && s.drift <= 0.36],
              ].map(([k, v, ok]) => (
                <div key={String(k)} className="rounded-lg p-3 bg-ink">
                  <p className={note}>{k}</p>
                  <strong className={ok ? "text-teal-300" : "text-slate-200"}>
                    {typeof v === "number" ? v.toFixed(2) : "—"}
                  </strong>
                </div>
              ))}
            </div>
            <p className={note}>
              {s
                ? stats.flagged +
                  " matched · " +
                  stats.skipped +
                  " skipped after matching"
                : scanning
                  ? "Collecting prices · " + stats.seen + "/9"
                  : "Waiting for a run."}{" "}
              A window qualifies if the last eight moves cover enough distance
              but finish close to where they started. Checked every ten ticks.
            </p>
          </section>
        </div>
        <div className="min-w-0 space-y-4">
          <button
            className={button + " text-sky-200 w-full"}
            disabled={!ready || locked}
            onClick={() => begin("price")}
          >
            Check prices only
          </button>
          <Payoffs
            pay={snapshot?.pay ?? { touch: 168, higher: 44 }}
            stamp={snapshot?.stamp ?? "Example prices only"}
          />
          <section className={panel}>
            <div className="flex justify-between items-center">
              <h3 className="font-semibold">Round history</h3>
              <button
                className={button + " text-xs"}
                disabled={!history.length || locked}
                onClick={() => download(history)}
              >
                Save CSV
              </button>
            </div>
            <p className={note}>
              Latest 100 submitted rounds. Save before switching accounts or
              leaving. CSV excludes account and contract IDs.
            </p>
            {!history.length && <p className={note}>No rounds yet.</p>}
            <div className="space-y-2 max-h-96 overflow-auto">
              {history.map((r, i) => (
                <article
                  key={i}
                  className="bg-ink rounded-xl p-3 text-xs space-y-2"
                >
                  <div className="flex justify-between gap-1">
                    <strong>
                      {r.kind.toUpperCase()} ·{" "}
                      {new Date(r.signal.epoch * 1000).toLocaleTimeString()}
                    </strong>
                    <strong className={tone(r.net ?? 0)}>
                      {r.net === null ? "Incomplete" : signed(r.net)}
                    </strong>
                  </div>
                  <p className="text-sky-200">
                    Window {r.window} · {r.timing}
                  </p>
                  {r.legs.map((l, j) => (
                    <p key={j} className="break-words text-slate-300">
                      {j ? "Higher" : "Touch"} ·{" "}
                      {l.id ? "#" + l.id : "Unconfirmed"} ·{" "}
                      {l.net === undefined ? "Check statement" : signed(l.net)}
                      {l.entry
                        ? " · entered " +
                          new Date(l.entry * 1000).toLocaleTimeString()
                        : ""}
                    </p>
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
