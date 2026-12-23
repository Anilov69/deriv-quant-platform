import { useState, useMemo, useRef, useEffect } from "react";
import GenesisBrain from "@/components/GenesisBrain";
import type { Account, DerivSession, SymbolInfo } from "@/deriv";
import {
  capture,
  explainResults,
  ideas,
  parseIdea,
  preset,
  type Idea,
  codes,
  digits,
  example,
  evaluate,
  hundredths,
  nameOf,
  original,
  pack,
  ratioOf,
  search,
  wins,
  type Basket,
  type Prices,
} from "@/utils/genesis";

const panel =
  "rounded-2xl border border-line bg-panel p-4 sm:p-5 space-y-4 min-w-0";
const field =
  "mt-1 w-full min-w-0 rounded-lg border border-slate-700 bg-ink px-2 py-2.5 font-mono text-sm text-slate-100 focus:border-violet-300";
const button =
  "rounded-lg border border-slate-700 px-3 py-2 text-xs hover:border-violet-300 disabled:opacity-40";
const primary =
  "rounded-lg bg-violet-300 text-slate-950 text-sm font-semibold px-4 py-2.5 hover:bg-violet-200 disabled:opacity-40";
const note = "text-xs text-slate-400 leading-5";
const money = (c: number, plus = false, precision = 2) =>
  (c < 0 ? "−" : plus && c > 0 ? "+" : "") +
  "$" +
  (Math.abs(c) / 100).toFixed(precision);
const color = (c: number) =>
  c < 0 ? "text-rose-300" : c > 0 ? "text-teal-300" : "text-slate-300";
const rr = (b: Basket) =>
  b.loss ? ratioOf(b).toFixed(2) + "×" : "No loss in model";
const count = (v: number) => v.toLocaleString("en-US");
const summary = (b: Basket) => b.legs.map((o) => nameOf(o.code)).join(" + ");

function Outcomes({ basket: b }: { basket: Basket }) {
  const [digit, setDigit] = useState(0);
  const scale = Math.max(1, ...b.net.map(Math.abs));
  const paid = b.legs.filter((o) => wins(o.code, digit));
  const sum = paid.reduce((n, o) => n + o.gross, 0);
  return (
    <div className="bg-ink rounded-xl p-3 space-y-3">
      <div className="flex items-center justify-between text-xs">
        <span className="text-slate-200 font-medium">Net by final digit</span>
        <span className="text-slate-400">Tap a bar</span>
      </div>
      <div className="relative grid grid-cols-10 gap-0.5 sm:gap-1">
        <div className="absolute left-0 right-0 top-[68px] border-t border-slate-600" />
        {b.net.map((n, d) => (
          <button
            key={d}
            type="button"
            aria-pressed={digit === d}
            aria-label={"Digit " + d + " net " + money(n, true)}
            onClick={() => setDigit(d)}
            className={
              "relative rounded-md py-0.5 " +
              (digit === d
                ? "bg-violet-300/10 ring-1 ring-violet-300"
                : "hover:bg-slate-800")
            }
          >
            <div className="relative h-[132px]">
              <span
                className={
                  "absolute inset-x-[16%] " +
                  (n > 0
                    ? "rounded-t bg-teal-300"
                    : n < 0
                      ? "rounded-b bg-rose-400"
                      : "bg-slate-400")
                }
                style={{
                  height: n ? Math.max(2, (62 * Math.abs(n)) / scale) : 2,
                  ...(n > 0 ? { bottom: "50%" } : { top: "50%" }),
                }}
              />
            </div>
            <span className="font-mono text-xs">{d}</span>
          </button>
        ))}
      </div>
      <div className="text-xs flex items-center justify-between gap-2">
        <span>
          Digit <b>{digit}</b> ·{" "}
          {paid.length
            ? paid.map((o) => nameOf(o.code)).join(" + ")
            : "No payout"}
        </span>
        <b className={color(b.net[digit]) + " text-base font-mono"}>
          {money(b.net[digit], true)}
        </b>
      </div>
      <p className={note}>
        {money(sum)} returned − {money(b.cost)} spent
      </p>
    </div>
  );
}
function BasketCard({ basket: b }: { basket: Basket }) {
  return (
    <>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          ["Profitable digits", b.hits * 10 + "%"],
          ["Smallest win", money(b.minWin, true)],
          ["Worst loss", money(-b.loss)],
          ["Reward / risk", rr(b)],
        ].map(([k, v]) => (
          <div key={k}>
            <div className={note}>{k}</div>
            <div className="font-mono font-semibold text-base">{v}</div>
          </div>
        ))}
      </div>
      <Outcomes basket={b} />
      <div className="space-y-2 text-xs">
        <div className="grid grid-cols-[1fr_auto_auto] gap-x-4 gap-y-2 items-center">
          <span className="text-slate-400">Contract</span>
          <span className="text-slate-400 text-right">Stake</span>
          <span className="text-slate-400 text-right">If it pays</span>
          {b.legs.map((o) => (
            <div key={o.code} className="contents">
              <span className="font-semibold">{nameOf(o.code)}</span>
              <span className="text-right font-mono">{money(o.cost)}</span>
              <span className="text-right font-mono">{money(o.gross)}</span>
            </div>
          ))}
        </div>
        <div className="flex justify-between border-t border-slate-700 pt-3">
          <span>Total cost</span>
          <span className="font-mono">{money(b.cost)}</span>
        </div>
      </div>
      <div className="rounded-lg border border-line p-3 space-y-1">
        <div className="flex justify-between items-center flex-wrap gap-1 text-xs">
          <span>Mean net per round</span>
          <span className={"font-mono font-semibold " + color(b.sum)}>
            {money(b.sum / 10, true, 3)} ({((10 * b.sum) / b.cost).toFixed(2)}%)
          </span>
        </div>
        <p className={note}>
          {b.sum < 0
            ? "This payoff loses money on average under equal digit probabilities."
            : b.sum === 0
              ? "Break-even under equal digit probabilities."
              : "Positive in this snapshot. Verify all prices and settlement assumptions independently."}
        </p>
      </div>
      <details className="text-xs">
        <summary className="cursor-pointer text-violet-200">
          Check all ten outcomes
        </summary>
        <table className="w-full mt-3 text-right font-mono">
          <thead className="text-slate-400">
            <tr>
              <th className="text-left">Digit</th>
              <th>Gross</th>
              <th>Net</th>
            </tr>
          </thead>
          <tbody>
            {b.net.map((n, d) => (
              <tr key={d} className="border-t border-line">
                <td className="py-1.5 text-left">{d}</td>
                <td>{money(n + b.cost)}</td>
                <td className={color(n)}>{money(n, true)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </>
  );
}

function Origin({ book }: { book: Prices }) {
  const three = original(book.offers, book.unit);
  const under = book.offers.find(
    (o) => o.code === "U3" && o.cost === 3 * book.unit,
  );
  const same = under ? evaluate([under]) : null;
  return (
    <section className={panel}>
      <h2 className="font-semibold">The original three Matches</h2>
      <p className={note}>
        Match 0, 1 and 2 cover the same three digits as Under 3 when every
        contract settles on the same tick. Compare them at the same total cost
        of {money(3 * book.unit)}.
      </p>
      {three && same ? (
        <>
          <table className="w-full text-right text-xs tabular-nums">
            <thead className="text-slate-400">
              <tr>
                <th className="text-left">Basket</th>
                <th>Win</th>
                <th>Loss</th>
                <th>Mean</th>
              </tr>
            </thead>
            <tbody>
              {[three, same].map((b, i) => (
                <tr key={i} className="border-t border-line">
                  <td className="text-left py-3">
                    {i ? "Under 3" : "3 Matches"}
                  </td>
                  <td className="text-teal-300">{money(b.minWin, true)}</td>
                  <td>{money(-b.loss)}</td>
                  <td className={color(b.sum)}>{money(b.sum / 10, true, 3)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="rounded-lg bg-ink p-3 text-sm text-slate-200">
            {three.minWin === same.minWin
              ? "Identical net payoffs on all ten digits."
              : (same.minWin > three.minWin ? "Under 3" : "Three Matches") +
                " pays " +
                money(Math.abs(same.minWin - three.minWin)) +
                " more on 0, 1 or 2. The other seven losses are identical."}
          </p>
        </>
      ) : (
        <p className={note}>
          The comparison needs Match 0, 1 and 2 at the base stake and Under 3 at
          triple the stake.{" "}
          {book.multi
            ? "Some prices are missing."
            : "Enable three stake sizes for this comparison."}
        </p>
      )}
    </section>
  );
}

const presets = [
  {
    title: "Three Matches",
    hits: 3,
    pins: [0, 1, 2],
    loss: "1.05",
    profit: "0.70",
    ratio: "1.50",
  },
  {
    title: "Even split",
    hits: 5,
    pins: [],
    loss: "0.70",
    profit: "0.20",
    ratio: "0.80",
  },
  {
    title: "60% at 1:1",
    hits: 6,
    pins: [],
    loss: "1.05",
    profit: "0.01",
    ratio: "1.00",
  },
];

type Props = {
  session: Pick<DerivSession, "quote" | "accountId" | "live"> | null;
  account?: Account;
  currency: string;
  symbols: SymbolInfo[];
  onConnect: () => void;
};
function AutomaticResult({
  book,
  idea,
  partial,
  report,
}: {
  book: Prices;
  idea: Idea;
  partial: boolean;
  report: ReturnType<typeof search>;
}) {
  const b = report[idea.rank];
  const goal = idea.goal;
  const instructions =
    idea.label === ideas[0]
      ? "Find the most winning digits where the smallest win covers the biggest loss."
      : idea.label === ideas[1]
        ? "Cover as many winning digits as possible, even if each win is small."
        : idea.label === ideas[2]
          ? "Find the largest minimum win, even if it wins rarely."
          : idea.label === ideas[3]
            ? "Find the biggest minimum win on exactly 0, 1 and 2."
            : "Win on at least " +
              goal.hits +
              " of 10 digits, with at least " +
              money(goal.profit) +
              " profit on each win.";
  const groups = b ? explainResults(b) : [];
  const losing = b?.net.filter((n) => n < 0).length ?? 0;
  const flat = b ? 10 - b.hits - losing : 0;
  return (
    <section className={panel} aria-label="Automatic result">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-medium text-violet-200">
          {book.symbol
            ? partial
              ? "Early result"
              : "Deriv snapshot"
            : "Example prices"}
        </span>
        <span className="text-slate-400">
          {count(report.count)} combinations checked
        </span>
      </div>
      <div className="space-y-1.5">
        <p className="text-xs text-slate-400 break-words">{idea.label}</p>
        <h2 className="text-xl font-bold leading-tight">
          {!b
            ? "No match for this goal"
            : b.sum < 0
              ? "Losses outweigh wins on average"
              : b.sum === 0
                ? "Break-even on paper"
                : "Positive average on paper"}
        </h2>
        {b ? (
          <p className="text-sm leading-6 text-slate-300">
            {b.sum !== 0 ? (
              <>
                At these prices, the model {b.sum < 0 ? "loses" : "gains"}{" "}
                <b className={color(b.sum)}>{money(Math.abs(b.sum))}</b> on
                average per ten rounds.
              </>
            ) : (
              "The ten possible results add up to zero."
            )}{" "}
            {b.sum > 0
              ? "This needs independent testing. Prices may have changed."
              : ""}
          </p>
        ) : (
          <p className="text-sm leading-6 text-slate-300">
            None of the combinations checked met all your conditions.{" "}
            {partial
              ? "More prices are coming in."
              : "You can try another idea below."}
          </p>
        )}
      </div>
      {b && (
        <>
          <div className="space-y-3 rounded-xl border border-line bg-ink p-3 sm:p-4">
            <p className="text-sm font-semibold">
              {summary(b)}{" "}
              <span className="font-normal text-slate-400">
                · {money(b.cost)} total
              </span>
            </p>
            <div
              className="grid grid-cols-10 gap-1"
              aria-label="Profit or loss for each final digit"
            >
              {b.net.map((n, d) => (
                <div
                  key={d}
                  title={"Digit " + d + " · " + money(n, true)}
                  className={
                    "rounded-md text-center py-2 text-xs font-mono font-bold " +
                    (n > 0
                      ? "bg-teal-300/15 text-teal-200"
                      : n < 0
                        ? "bg-rose-400/15 text-rose-200"
                        : "bg-slate-800 text-slate-300")
                  }
                >
                  {d}
                </div>
              ))}
            </div>
            <p className="text-xs">
              <span className="text-teal-200">
                {b.hits} winning {b.hits === 1 ? "digit" : "digits"}
              </span>{" "}
              ·{" "}
              <span className="text-rose-200">
                {losing} losing {losing === 1 ? "digit" : "digits"}
              </span>
              {flat > 0 ? " · " + flat + " flat" : ""}
            </p>
            {groups.map(({ net, ds }) => (
              <div
                key={net}
                className="flex gap-3 justify-between items-center text-xs"
              >
                <span className="text-slate-300">
                  If it ends in {ds.join(", ")}
                </span>
                <b className={"font-mono shrink-0 " + color(net)}>
                  {net > 0 ? "Win " : net < 0 ? "Lose " : ""}
                  {money(Math.abs(net))}
                </b>
              </div>
            ))}
          </div>
          {losing > 0 && b.loss > b.minWin && (
            <p className="text-xs text-amber-200">
              One full loss costs as much as {(b.loss / b.minWin).toFixed(1)} of
              the smallest wins.
            </p>
          )}
        </>
      )}
      <p className={note}>
        {instructions} Total cost capped at {money(goal.loss)}. This assumes
        equally likely digits and one shared final tick.
      </p>
      <details className="text-xs leading-5 text-slate-300">
        <summary className="cursor-pointer text-violet-200">
          How did Genesis decide?
        </summary>
        <div className="mt-3 space-y-2">
          <p>
            Genesis checks up to four distinct contracts with stakes of $0.35,
            $0.70 or $1.05. {count(report.matched)} combinations fit this goal.{" "}
            {idea.rank === "highestMean"
              ? "It selects the highest average net result."
              : idea.rank === "broadest"
                ? "It favors the most winning digits, using the average dollar result to break ties."
                : "It compares the smallest win of each combination and selects the largest."}
          </p>
          {b && (
            <>
              <p>
                For each digit we add all payouts, then subtract the total cost.
                The ten net results add up to {money(b.sum, true)}. That’s an
                average of {money(b.sum / 10, true, 3)} per round. The actual
                next ten outcomes can be different.
              </p>
              {b.legs.map((leg) => (
                <p key={leg.code}>
                  {nameOf(leg.code)} · costs {money(leg.cost)} · returns{" "}
                  {money(leg.gross)} on a hit
                </p>
              ))}
            </>
          )}
          <p>
            {!report.matched
              ? "No match in this search."
              : report.highestMean && report.highestMean.sum <= 0
                ? "None of the combinations meeting your goal had a positive average."
                : "Some matching combinations had a positive average on paper."}{" "}
            This calculation cannot establish a trading advantage.
          </p>
        </div>
      </details>
    </section>
  );
}

export default function GenesisPage(props: Props) {
  const { account, session, symbols, currency, onConnect } = props;
  const markets = symbols.filter((m) => m.family !== "step");
  const symbol =
    (markets.find((m) => m.symbol === "R_100") ?? markets[0])?.symbol ?? "";
  const ready =
    !!session &&
    session.live &&
    !!account &&
    account.id === session.accountId &&
    currency === "USD" &&
    account.currency === "USD" &&
    !!symbol;
  const [advanced, setAdvanced] = useState(false);
  const [idea, setIdea] = useState<Idea>(() => preset(0));
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState("");
  const [attempt, restart] = useState(0);
  const [stopped, stop] = useState(false);
  const [progress, setProgress] = useState(0);
  const [failure, setFailure] = useState("");
  const [snap, setSnap] = useState<Prices | null>(null);
  const [preview, setPreview] = useState<Prices | null>(null);
  const sample = useMemo(() => example(35, true), []);
  const runId = useRef(0);
  const resultRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    setSnap(null);
    setPreview(null);
    stop(false);
    setProgress(0);
    setFailure("");
  }, [session, account?.id, symbol, currency]);
  useEffect(() => {
    if (!ready || !session || !account || advanced || stopped || snap) return;
    const id = ++runId.current;
    const valid = () =>
      id === runId.current && session.live && session.accountId === account.id;

    setProgress(0);
    setLoading(true);
    setFailure("");
    setPreview(null);
    // A deferred start avoids duplicate requests on development remounts.
    const timer = setTimeout(() => {
      if (!valid()) return;
      void capture(
        symbol,
        35,
        true,
        (r) => session.quote(r),
        valid,
        (i) => {
          if (valid()) setProgress(i);
        },
        (data) => {
          if (valid()) setPreview(data);
        },
      )
        .then((data) => {
          if (valid()) setSnap(data);
        })
        .catch(() => {
          if (valid()) {
            setFailure(
              "Couldn’t finish reading prices. Showing example prices instead.",
            );
            setPreview(null);
          }
        })
        .finally(() => {
          if (id === runId.current) {
            setLoading(false);
          }
        });
    }, 0);
    return () => {
      runId.current++;
      clearTimeout(timer);
      setLoading(false);
      setPreview(null);
    };
  }, [ready, session, account?.id, symbol, advanced, stopped, attempt, snap]);
  function cancel() {
    runId.current++;
    setLoading(false);
    stop(true);
    setPreview(null);
    setFailure("");
  }
  function refresh() {
    setSnap(null);
    stop(false);
    restart((x) => x + 1);
  }
  function choose(next: Idea) {
    setProblem("");
    setDraft("");
    setIdea(next);
    requestAnimationFrame(() => {
      if (
        resultRef.current &&
        resultRef.current.getBoundingClientRect().top < 0
      )
        resultRef.current.scrollIntoView({ block: "start" });
    });
  }
  const current = ready ? (snap ?? preview) : null;
  const book = current?.symbol === symbol ? current : sample;
  const report = useMemo(() => search(book.offers, idea.goal), [book, idea]);
  if (advanced)
    return (
      <>
        <div className="mx-auto max-w-6xl px-3 pt-4 sm:px-6">
          <button className={button} onClick={() => setAdvanced(false)}>
            ← Back to automatic search
          </button>
        </div>
        <Designer
          {...props}
          initial={snap?.symbol === symbol && ready ? snap : null}
        />
      </>
    );
  return (
    <main className="mx-auto max-w-5xl p-3 sm:p-6 space-y-4">
      <header className="flex justify-between items-center gap-2">
        <div>
          <p className="text-[10px] text-violet-300 uppercase tracking-[.2em] font-bold">
            17 / Automatic search
          </p>
          <h1 className="text-2xl font-bold">Genesis</h1>
        </div>
        <span className="text-xs text-slate-300 border border-line rounded-full px-3 py-1.5">
          Research only · No trades
        </span>
      </header>
      <GenesisBrain
        book={book}
        idea={idea}
        result={report[idea.rank]}
        loading={loading}
      />
      <div className="grid items-start gap-4 lg:grid-cols-[1.2fr_1fr]">
        <div ref={resultRef} className="space-y-3 min-w-0 scroll-mt-3">
          <div className="rounded-xl bg-violet-400/5 border border-violet-400/20 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0 text-sm">
                <p className="font-medium text-violet-100">
                  {loading
                    ? "Checking " + symbol + " · " + progress + "/120"
                    : book.symbol
                      ? symbol + " · " + new Date(book.end).toLocaleTimeString()
                      : "Using example prices"}
                </p>
                <p className={note}>
                  {loading
                    ? book.symbol
                      ? "Early results below. Still comparing prices."
                      : "I’ll show the first results after 40 prices."
                    : failure ||
                      (book.symbol
                        ? "Prices can change during a scan."
                        : stopped
                          ? "Scan stopped."
                          : session
                            ? "A USD digit market is needed for Deriv prices."
                            : "Connect to check Deriv prices automatically.")}
                </p>
              </div>
              {loading ? (
                <button className={button + " shrink-0"} onClick={cancel}>
                  Stop scan
                </button>
              ) : ready ? (
                <button className={button + " shrink-0"} onClick={refresh}>
                  Scan again
                </button>
              ) : !session ? (
                <button className={button + " shrink-0"} onClick={onConnect}>
                  Connect
                </button>
              ) : null}
            </div>
            {loading && (
              <progress
                className="w-full h-1.5 accent-violet-300"
                aria-label="Price scan"
                value={progress}
                max={120}
              />
            )}
            {book.missing.length > 0 && (
              <p className="text-xs text-amber-200">
                {book.missing.length} prices unavailable. Only returned prices
                were compared.
              </p>
            )}
          </div>
          {loading && !book.symbol ? (
            <div className={panel}>
              <p className="text-sm">Finding combinations for “{idea.label}”</p>
              <p className={note}>
                No settings needed. Genesis is checking prices and will compare
                what you’d win or lose on each digit.
              </p>
            </div>
          ) : (
            <AutomaticResult
              book={book}
              idea={idea}
              partial={loading}
              report={report}
            />
          )}
        </div>
        <div className="space-y-4 min-w-0">
          <section className={panel}>
            <h2 className="font-semibold text-base">Try another idea</h2>
            <div className="grid grid-cols-2 gap-2">
              {ideas.map((label, i) => (
                <button
                  type="button"
                  className={
                    button +
                    " min-h-11 " +
                    (label === idea.label
                      ? "bg-violet-300/10 border-violet-300 text-violet-200"
                      : "")
                  }
                  key={label}
                  aria-pressed={label === idea.label}
                  onClick={() => choose(preset(i))}
                >
                  {label}
                </button>
              ))}
            </div>
            <form
              className="space-y-2"
              onSubmit={(event) => {
                event.preventDefault();
                const next = parseIdea(draft);
                if (typeof next === "string") setProblem(next);
                else choose(next);
              }}
            >
              <label className="block text-sm">
                Or write a short goal
                <input
                  type="text"
                  maxLength={140}
                  className={field + " text-base"}
                  value={draft}
                  onChange={(e) => {
                    setDraft(e.target.value);
                    setProblem("");
                  }}
                  placeholder="Win 40% of the time, risk $1"
                />
              </label>
              <p className={note}>
                I can read win rate, maximum risk and minimum profit. Try “risk
                $1, make $0.50”.
              </p>
              {problem && (
                <p role="alert" className="text-xs text-amber-200">
                  {problem} The previous result is unchanged.
                </p>
              )}
              <button
                type="submit"
                disabled={!draft.trim()}
                className={primary + " w-full"}
              >
                Check my idea
              </button>
            </form>
          </section>
          <details className="rounded-xl border border-line p-3">
            <summary className="text-sm text-violet-200 cursor-pointer">
              Compare with the original three Matches
            </summary>
            <div className="mt-3">
              {loading && !book.symbol ? (
                <p className={note}>Waiting for prices…</p>
              ) : (
                <Origin book={book} />
              )}
            </div>
          </details>
          <button
            className={button + " w-full text-slate-300"}
            onClick={() => setAdvanced(true)}
          >
            Advanced designer
          </button>
        </div>
      </div>
    </main>
  );
}

function Designer({
  initial,
  session,
  account,
  symbols,
  currency,
  onConnect,
}: Props & { initial: Prices | null }) {
  const markets = symbols.filter((s) => s.family !== "step");
  const [market, setMarket] = useState(initial?.symbol ?? "");
  const symbol =
    markets.find((m) => m.symbol === market)?.symbol ??
    markets[0]?.symbol ??
    "";
  const [base, setBase] = useState("0.35");
  const [multi, setMulti] = useState(true);
  const [limits, setLimits] = useState(presets[0]);
  const [snap, setSnap] = useState<Prices | null>(initial);
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState("");
  const [tab, setTab] = useState(0);
  const token = useRef(0);
  const unit = hundredths(base);
  const validUnit = unit >= 35 && unit <= 10000;
  const loss = hundredths(limits.loss),
    profit = hundredths(limits.profit),
    ratio = hundredths(limits.ratio);
  const err = !validUnit
    ? "Enter a base stake from $0.35 to $100."
    : loss < 0 || profit < 1 || ratio < 0
      ? "Use up to two decimals. Minimum win must be positive."
      : "";
  const pins = pack(limits.pins);
  const usable =
    !!session &&
    !!account &&
    account.id === session.accountId &&
    session.live &&
    currency === "USD" &&
    account.currency === "USD" &&
    !!symbol;
  useEffect(() => {
    setSnap(initial?.symbol === symbol ? initial : null);
    setRunning(false);
    setStatus("");
    return () => {
      token.current++;
    };
  }, [session, account?.id, symbol, currency, initial]);
  const sample = useMemo(
    () => (validUnit ? example(unit, multi) : null),
    [validUnit, unit, multi],
  );
  const book =
    snap &&
    snap.unit === unit &&
    snap.multi === multi &&
    snap.symbol === symbol &&
    usable
      ? snap
      : sample;
  const results = useMemo(
    () =>
      book && !err
        ? search(book.offers, {
            unit,
            loss,
            profit,
            hits: limits.hits,
            pins,
            ratio,
          })
        : null,
    [book, err, unit, loss, profit, limits.hits, pins, ratio],
  );
  function clearPrices() {
    token.current++;
    setRunning(false);
    setSnap(null);
    setStatus("");
    setTab(0);
  }
  async function scan() {
    if (!session || !usable || !account || running || !validUnit) return;
    const run = ++token.current;
    setRunning(true);
    setStatus("Requesting one-tick prices…");
    try {
      const data = await capture(
        symbol,
        unit,
        multi,
        (r) => session.quote(r),
        () =>
          run === token.current &&
          session.live &&
          session.accountId === account.id,
        (i, total) => setStatus("Reading prices · " + i + " / " + total),
      );
      if (run === token.current) {
        setSnap(data);
        setStatus("");
        setTab(0);
      }
    } catch (e) {
      if (run === token.current)
        setStatus(
          (e instanceof Error ? e.message : "Scan failed.") +
            " Previous prices remain displayed.",
        );
    } finally {
      if (run === token.current) setRunning(false);
    }
  }
  function apply(next: typeof limits) {
    setLimits(next);
    setTab(0);
  }
  const frontier = results?.frontier.filter((b): b is Basket => !!b) ?? [];
  const choices = [results?.best, results?.highestMean, results?.broadest];
  const selected = choices[tab] ?? choices[0];
  const partial = !!book?.missing.length;
  const reason = !results
    ? ""
    : !results.pinned
      ? "No profitable basket covered all pinned digits."
      : !results.safe
        ? "Every basket covering the pins exceeded the loss cap."
        : !results.profitable
          ? "The minimum win ruled out every basket inside the loss cap."
          : !results.covered
            ? "The largest feasible coverage before the ratio check was " +
              frontier[frontier.length - 1].hits * 10 +
              "%."
            : "The best reward / risk at your requested coverage or higher was " +
              Math.max(
                ...frontier.filter((b) => b.hits >= limits.hits).map(ratioOf),
              ).toFixed(3) +
              "×, below " +
              limits.ratio +
              "×.";
  return (
    <main className="mx-auto max-w-6xl p-3 sm:p-6 text-sm space-y-4">
      <header className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <p className="uppercase text-[10px] font-bold tracking-[0.2em] text-violet-300">
            17 / Digit strategies
          </p>
          <h1 className="text-2xl font-bold tracking-tight">
            Genesis{" "}
            <span className="text-slate-400 font-normal">
              / Payoff designer
            </span>
          </h1>
        </div>
        <span className="rounded-full border border-violet-400/40 text-xs px-3 py-1.5 text-violet-200">
          Research only · No orders
        </span>
      </header>
      <div className="rounded-xl bg-violet-400/5 border border-violet-400/20 p-3 space-y-2">
        <div className="flex flex-wrap gap-2 items-center justify-between">
          <div>
            <p className="text-violet-100 font-semibold">
              {book?.symbol
                ? book.symbol + " · Quote snapshot"
                : "Illustrative USD prices"}
            </p>
            <p className={note}>
              {book?.symbol
                ? book.offers.length +
                  " valid prices · " +
                  new Date(book.end).toLocaleTimeString() +
                  " · collected over " +
                  Math.ceil((book.end - book.start) / 1000) +
                  "s"
                : "Synthetic examples. Change the targets to rerun the search."}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {session ? (
              <>
                <select
                  className="w-32 rounded-lg border border-line bg-ink p-2 text-xs"
                  aria-label="Digit market"
                  value={symbol}
                  disabled={running}
                  onChange={(e) => {
                    clearPrices();
                    setMarket(e.target.value);
                  }}
                >
                  {markets.map((s) => (
                    <option key={s.symbol}>{s.symbol}</option>
                  ))}
                </select>
                {running ? (
                  <button
                    className={button}
                    onClick={() => {
                      token.current++;
                      setRunning(false);
                      setStatus(
                        "Scan stopped. Previous prices remain displayed.",
                      );
                    }}
                  >
                    Cancel scan
                  </button>
                ) : (
                  <button
                    className={button}
                    disabled={!usable || !validUnit}
                    onClick={scan}
                  >
                    Read {multi ? 120 : 40} quotes
                  </button>
                )}
                {snap && (
                  <button
                    className={button}
                    disabled={running}
                    onClick={clearPrices}
                  >
                    Use example
                  </button>
                )}
              </>
            ) : (
              <button className={button} onClick={onConnect}>
                Connect for quotes
              </button>
            )}
          </div>
        </div>
        {status && (
          <p className="text-xs text-violet-100" role="status">
            {status}
          </p>
        )}
        {session && !usable && (
          <p className={note}>
            Select an available digit market on a connected USD account to read
            quotes.
          </p>
        )}
        {partial && (
          <details className="text-xs text-amber-200">
            <summary>
              Partial scan · {book?.missing.length} missing prices omitted.
              Results apply only to returned quotes.
            </summary>
            <p className="mt-2 break-words">{book?.missing.join(", ")}</p>
          </details>
        )}
        {book?.symbol && (
          <p className="text-xs text-amber-200">
            Prices were read sequentially. They can change and may never be
            available together.
          </p>
        )}
      </div>
      <p className={note}>
        Each of the ten digits is assigned 10%. All legs must settle on the same
        final digit. Different settlement ticks can change every result.
      </p>
      <div className="grid gap-4 lg:grid-cols-[.92fr_1.08fr] items-start">
        <div className="space-y-4 min-w-0">
          <section className={panel}>
            <div className="flex items-center justify-between">
              <h2 className="font-semibold text-base">Design the payoff</h2>
              <button
                className="text-violet-300 text-xs"
                onClick={() => {
                  clearPrices();
                  setBase("0.35");
                  setMulti(true);
                  apply(presets[0]);
                }}
              >
                Reset example
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {presets.map((p) => (
                <button
                  key={p.title}
                  className={
                    button +
                    (p === limits
                      ? " border-violet-400 bg-violet-400/10 text-violet-200"
                      : "")
                  }
                  onClick={() => apply(p)}
                >
                  {p.title}
                </button>
              ))}
            </div>
            <label className="block text-xs">
              Minimum chance of profit{" "}
              <b className="float-right font-mono text-violet-200 text-base">
                {limits.hits * 10}%
              </b>
              <input
                className="mt-2 w-full accent-violet-300"
                type="range"
                min={1}
                max={10}
                step={1}
                value={limits.hits}
                onChange={(e) => apply({ ...limits, hits: +e.target.value })}
              />
            </label>
            <div>
              <div className="flex justify-between text-xs mb-2">
                <span>Digits that must profit</span>
                <button
                  className="text-violet-200"
                  onClick={() => apply({ ...limits, pins: [] })}
                >
                  Clear pins
                </button>
              </div>
              <div className="grid grid-cols-10 gap-1">
                {digits.map((d) => (
                  <button
                    key={d}
                    aria-label={"Require digit " + d}
                    aria-pressed={limits.pins.includes(d)}
                    className={
                      "rounded-md font-mono py-2.5 " +
                      (limits.pins.includes(d)
                        ? "bg-violet-300 text-ink font-bold"
                        : "bg-ink text-slate-300")
                    }
                    onClick={() =>
                      apply({
                        ...limits,
                        pins: limits.pins.includes(d)
                          ? limits.pins.filter((x) => x !== d)
                          : [...limits.pins, d],
                      })
                    }
                  >
                    {d}
                  </button>
                ))}
              </div>
              <p className="mt-1.5 text-[11px] text-slate-400">
                {limits.pins.length
                  ? "At least " +
                    Math.max(limits.pins.length, limits.hits) * 10 +
                    "% must profit including the pinned digits."
                  : "Any profitable digits count."}
              </p>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <label>
                Base stake ($)
                <input
                  inputMode="decimal"
                  disabled={running}
                  value={base}
                  className={field}
                  onChange={(e) => {
                    clearPrices();
                    setBase(e.target.value);
                  }}
                />
              </label>
              {(["loss", "profit", "ratio"] as const).map((k, i) => (
                <label key={k}>
                  {
                    [
                      "Maximum loss ($)",
                      "Minimum win ($)",
                      "Min reward / risk (×)",
                    ][i]
                  }
                  <input
                    className={field}
                    inputMode="decimal"
                    value={limits[k]}
                    onChange={(e) => apply({ ...limits, [k]: e.target.value })}
                  />
                </label>
              ))}
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-200">
              <input
                type="checkbox"
                className="accent-violet-300"
                checked={multi}
                disabled={running}
                onChange={(e) => {
                  clearPrices();
                  setMulti(e.target.checked);
                }}
              />
              Allow three stake sizes (1×, 2× and 3×)
            </label>
            <p className={note}>
              Up to four distinct one-tick contracts totaling at most{" "}
              {validUnit ? money(unit * 4) : "four base stakes"}. Loss is the
              worst net result. Reward is the smallest positive net result.
              Changing the base stake or sizes restores example prices.
            </p>
          </section>
        </div>
        <section className={panel} aria-label="Search results">
          {err ? (
            <p role="alert" className="text-amber-200">
              {err}
            </p>
          ) : (
            results &&
            book && (
              <>
                <div className="flex gap-2 items-center justify-between flex-wrap text-xs">
                  <span className="text-violet-200">
                    {book.symbol ? book.symbol + " snapshot" : "Example"} ·{" "}
                    {count(results.count)} baskets
                  </span>
                  <b
                    className={
                      results.matched ? "text-teal-300" : "text-amber-200"
                    }
                  >
                    {count(results.matched)} meet all targets
                  </b>
                </div>
                {selected ? (
                  <>
                    <div className="grid grid-cols-3 text-xs rounded-lg bg-ink p-1">
                      {["Lowest cost", "Best mean", "Most wins"].map(
                        (title, i) => (
                          <button
                            key={i}
                            aria-pressed={tab === i}
                            className={
                              "rounded-md py-2 " +
                              (tab === i
                                ? "bg-violet-300 text-ink font-semibold"
                                : "text-slate-300")
                            }
                            onClick={() => setTab(i)}
                          >
                            {title}
                          </button>
                        ),
                      )}
                    </div>
                    <h2 className="text-lg font-semibold">
                      {summary(selected)}
                    </h2>
                    <BasketCard basket={selected} />
                  </>
                ) : (
                  <div className="rounded-xl border border-amber-200/20 bg-amber-300/5 p-4 space-y-3">
                    <h2 className="text-base font-semibold text-amber-200">
                      No fit in this search
                    </h2>
                    <p>{reason}</p>
                    <p className={note}>
                      Every allowed basket made from the {book.offers.length}{" "}
                      displayed prices was tested. Other sizes, prices and
                      maturities could give different results.
                    </p>
                    {limits.hits * (100 + ratio) >= 1000 &&
                      book.offers.every(
                        (o) =>
                          o.gross *
                            digits.filter((d) => wins(o.code, d)).length <
                          10 * o.cost,
                      ) && (
                        <p className="text-xs leading-5 text-amber-100">
                          The requested odds and reward would require a
                          nonnegative mean. Every individual price here has a
                          negative mean. Adding those payoffs cannot meet that
                          target.
                        </p>
                      )}
                  </div>
                )}
                <details className={note}>
                  <summary className="cursor-pointer text-violet-200">
                    How the search narrows down
                  </summary>
                  <div className="mt-2 space-y-1">
                    {(
                      [
                        [
                          "Positive outcome and required digits",
                          results.pinned,
                        ],
                        ["Within loss cap", results.safe],
                        ["All wins large enough", results.profitable],
                        ["Enough profitable digits", results.covered],
                        ["Reward / risk met", results.matched],
                      ] as const
                    ).map(([k, v]) => (
                      <div className="flex justify-between" key={k}>
                        <span>{k}</span>
                        <b>{count(v)}</b>
                      </div>
                    ))}
                    <p>
                      Mean net is the sum of the ten net outcomes divided by
                      ten. A flat outcome counts as neither a win nor a loss.
                      Cost ties favor higher mean, then more wins and a larger
                      minimum win.
                    </p>
                  </div>
                </details>
              </>
            )
          )}
        </section>
      </div>
      {book && results && (
        <div className="grid gap-4 lg:grid-cols-2 items-start">
          <Origin book={book} />
          <section className={panel}>
            <h2 className="font-semibold">Coverage vs reward</h2>
            <p className={note}>
              Best reward / risk for each exact win rate after the digit pins,
              loss cap and minimum win. Select a row to try its limits, rounded
              down.
            </p>
            {frontier.length === 0 ? (
              <p className="text-xs text-amber-200">
                No basket passed those first three checks.
              </p>
            ) : (
              frontier.map((b) => {
                const r = ratioOf(b);
                return (
                  <button
                    key={b.hits}
                    className="block w-full text-left hover:bg-ink rounded-lg p-1"
                    onClick={() =>
                      apply({
                        ...limits,
                        hits: b.hits,
                        ratio: b.loss
                          ? (
                              Math.floor((b.minWin * 100) / b.loss) / 100
                            ).toFixed(2)
                          : limits.ratio,
                      })
                    }
                  >
                    <div className="flex justify-between text-xs gap-2">
                      <b className="text-violet-200">{b.hits * 10}%</b>
                      <span className="flex-1 truncate text-slate-300">
                        {summary(b)}
                      </span>
                      <b className="font-mono">{rr(b)}</b>
                    </div>
                    <div className="h-1 mt-2 bg-ink rounded-full">
                      <div
                        className="h-1 bg-violet-300 rounded-full"
                        style={{
                          width:
                            (b.loss
                              ? Math.max(
                                  1,
                                  (100 * r) /
                                    Math.max(
                                      ...frontier
                                        .filter((x) => x.loss)
                                        .map(ratioOf),
                                    ),
                                )
                              : 100) + "%",
                        }}
                      />
                    </div>
                  </button>
                );
              })
            )}
          </section>
        </div>
      )}
      {book && (
        <details className={panel}>
          <summary className="text-violet-200 cursor-pointer">
            Inspect {book.offers.length} prices · {book.symbol || "example"}
          </summary>
          <p className={note}>
            The catalog has {codes.length} contracts per size. A winning leg
            returns the displayed gross amount including stake.{" "}
            {book.symbol
              ? "Quote amounts are frozen for this search."
              : "Synthetic rates pay 8.94× for Matches, 9.70/9 for Differs, 1.95× for parity and 9.50 divided by the covered digit count for Over and Under. Each payout is rounded down to cents."}
          </p>
          <div className="max-h-72 overflow-y-auto">
            <table className="w-full text-right text-xs tabular-nums">
              <thead className="text-slate-400 sticky top-0 bg-panel">
                <tr>
                  <th className="text-left">Contract</th>
                  <th>Stake</th>
                  <th>Gross</th>
                  <th>Digits</th>
                </tr>
              </thead>
              <tbody>
                {book.offers.map((o) => (
                  <tr
                    key={o.code + ":" + o.cost}
                    className="border-t border-line"
                  >
                    <td className="text-left py-2">{nameOf(o.code)}</td>
                    <td>{money(o.cost)}</td>
                    <td>{money(o.gross)}</td>
                    <td className="font-mono">
                      {digits.filter((d) => wins(o.code, d)).join("")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </main>
  );
}
