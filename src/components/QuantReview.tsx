import { useState } from "react";
import {
  money,
  requiredProbability,
  type ScanStats,
  pc,
  score,
  MIN_WINDOWS,
  type Result,
  type Evidence,
} from "@/utils/quantCheck";
import type { QuantTradePlan } from "@/utils/quantEngineMath";
import type { Quote } from "@/deriv";

type Inspection = {
  rule: "strict" | "demoModel";
  strictEv: number;
  plan: QuantTradePlan;
  quote: Quote;
  evidence: Evidence;
  pRealized: number;
  pImplied: number;
  raw: number;
  modelEv: number;
  evPct: number;
};
type Props = {
  sample?: Inspection;
  connected: boolean;
  min: number;
  stress: number;
  paper: Result[];
  pending: number;
  gaps: number;
  clear: () => void;
};
const box = "rounded-xl border border-line bg-panel p-4 space-y-3 min-w-0";
const label = "text-xs text-slate-400";
const pct = (v: number) => (v >= 0 ? "+" : "") + v.toFixed(1) + "%";

export function ReviewQuote({
  sample: q,
  connected,
  min,
  stress,
}: Pick<Props, "sample" | "connected" | "min" | "stress">) {
  const [estimate, setEstimate] = useState(55);
  const enough = q && q.evidence.n >= MIN_WINDOWS;
  const pass = enough && q.evPct >= min;
  const quote = q?.quote ?? { ask: 0.35, payout: 0.65 };
  const raw = q?.plan.pRealized ?? estimate / 100;
  const need = quote.ask / quote.payout;
  const needed = requiredProbability(quote, min);
  const adjusted = q ? q.pRealized : Math.max(0, raw - stress / 100);
  const ev = q?.evPct ?? 100 * (adjusted / need - 1);
  return (
    <section className={box}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold">Price check</h2>
        <span
          className={
            "rounded-full px-2 py-1 text-xs " +
            (pass
              ? "bg-teal-300/10 text-teal-200"
              : "bg-amber-300/10 text-amber-200")
          }
        >
          {!q
            ? connected
              ? "Scanning"
              : "Example"
            : !enough
              ? "Thin history"
              : pass
                ? q.rule === "demoModel"
                  ? "Demo model passes"
                  : "Meets price rule"
                : "Skip"}
        </span>
      </div>
      {q ? (
        <p className="font-mono text-xs break-words text-teal-200">
          {q.plan.symbol} · {q.plan.contract} · {q.plan.duration}
          {q.plan.unit} {q.plan.barrier} {q.plan.barrier2}
        </p>
      ) : connected ? (
        <p className="text-sm text-slate-300">
          Waiting for a fresh quote. The scanner below shows feeds, available
          contracts and errors.
        </p>
      ) : (
        <label className="block text-xs text-slate-300">
          Try a win probability of {estimate}%
          <input
            aria-label="Example probability"
            type="range"
            min="30"
            max="80"
            value={estimate}
            onChange={(e) => setEstimate(+e.target.value)}
            className="mt-2 block w-full accent-teal-300"
          />
        </label>
      )}
      {(q || !connected) && (
        <>
          <div className="flex justify-between gap-1 text-sm rounded-lg bg-ink p-3">
            <span>Risk {money(quote.ask)}</span>
            <b className="text-teal-200">
              Win {money(quote.payout - quote.ask)} net
            </b>
          </div>
          {(
            [
              ["Model", raw, "bg-sky-400"],
              ["Break-even", need, "bg-amber-300"],
              ...(enough || !q
                ? [
                    [
                      q && q.rule === "strict" ? "Checked" : "After stress",
                      adjusted,
                      "bg-teal-300",
                    ],
                  ]
                : []),
            ] as [string, number, string][]
          ).map(([name, n, color]) => (
            <div key={name} className="flex gap-2 items-center text-xs">
              <span className="w-20">{name}</span>
              <div className="flex-1 h-2 rounded-full overflow-hidden bg-ink">
                <div
                  className={color + " h-full rounded-full"}
                  style={{ width: pc(n) }}
                />
              </div>
              <b className="w-14 text-right tabular-nums">{pc(n)}</b>
            </div>
          ))}
          {q && (
            <p className={label}>
              {q.evidence.wins} wins in {q.evidence.n} older windows · lower
              estimate {pc(q.evidence.low)}
            </p>
          )}
          {q && enough && (
            <div className="grid grid-cols-2 gap-3 bg-ink p-3 rounded-lg text-xs">
              {(
                [
                  ["Strict", q.strictEv],
                  ["Demo model", q.modelEv],
                ] as const
              ).map(([name, value]) => (
                <div key={name} className="space-y-1">
                  <p className="text-slate-400">
                    {name} EV{" "}
                    {(q.rule === "strict") === (name === "Strict")
                      ? "· selected"
                      : ""}
                  </p>
                  <p
                    className={
                      "font-mono " +
                      (value >= min ? "text-teal-200" : "text-amber-200")
                    }
                  >
                    {pct(value)} · {value >= min ? "Pass" : "Skip"}
                  </p>
                </div>
              ))}
            </div>
          )}
          {q && enough && !pass && (
            <div className="rounded-lg bg-ink p-3 text-xs leading-5">
              <p className="text-amber-200">
                {pc(adjusted)} checked · {pc(needed)} needed for +{min}% EV
              </p>
              {q.raw < min
                ? "Even the original model falls short at this price."
                : q.modelEv < min
                  ? "The stress deduction takes this quote below the minimum."
                  : "The older tick windows do not support the model estimate at this price."}
              <p className="text-slate-400">
                Before checks {pct(q.raw)} EV · estimated net per order{" "}
                {money(adjusted * quote.payout - quote.ask)} after checks.
              </p>
            </div>
          )}
          {!q || enough ? (
            <p className="text-sm">
              Estimated return ·{" "}
              <b className={ev >= min ? "text-teal-200" : "text-amber-200"}>
                {pct(ev)}
              </b>{" "}
              after checks · need +{min}%
            </p>
          ) : (
            <p className="text-xs text-amber-200">
              At least {MIN_WINDOWS} complete windows required. No order.
            </p>
          )}
        </>
      )}
      <details className="text-xs leading-5 text-slate-300">
        <summary className="cursor-pointer text-teal-200">
          How a quote qualifies
        </summary>
        <p className="mt-2">
          The model watches up to 150 recent ticks. We exclude those ticks and
          replay the same barriers and duration on earlier, non-overlapping
          windows from up to 5,000 ticks. We use the lower of the model and a
          95% Wilson lower bound for strict entries. Demo model uses the model
          alone. Both subtract {stress} percentage points and need 40 complete
          windows. The offline example shows the stress deduction alone.
        </p>
        <p className="mt-2">
          This checks the payoff across market conditions. It cannot validate
          the exact signal. Dependence, changing prices, early sales and
          selecting from many quotes can change the result. Accumulators are
          excluded because the payout is variable.
        </p>
      </details>
    </section>
  );
}

function download(rows: Result[]) {
  const data = [
    [
      "Signal time",
      "Entry epoch",
      "Exit epoch",
      "Symbol",
      "Contract",
      "Duration",
      "Barriers",
      "Stake",
      "Gross",
      "Model P",
      "Checked P",
      "Model EV %",
      "Checked EV %",
      "Minimum EV %",
      "Passed",
      "Net simulated USD",
    ],
    ...rows.map((r) => [
      new Date(r.at).toISOString(),
      r.entry,
      r.end,
      r.symbol,
      r.contract,
      r.term,
      "Barrier " + (r.barrier || "none"),
      r.ask,
      r.payout,
      r.model,
      r.p,
      r.raw,
      r.ev,
      r.gate,
      r.passed,
      r.net.toFixed(2),
    ]),
  ];
  const url = URL.createObjectURL(
    new Blob([data.map((row) => row.join(",")).join("\n")], {
      type: "text/csv",
    }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "quant-forward-" + Date.now() + ".csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export default function QuantReview({
  paper,
  pending,
  gaps,
  clear,
}: Pick<Props, "paper" | "pending" | "gaps" | "clear">) {
  const all = score(paper);
  const skipped = score(paper.filter((r) => !r.passed));
  return (
    <section className={box}>
      <div className="flex justify-between items-center gap-2">
        <h2 className="font-semibold text-base">Forward test</h2>
        <span className="text-xs text-teal-200">Simulation only</span>
      </div>
      <p className={label + " leading-5"}>
        The test scores selected quotes under the strict rule, even when Demo
        model is selected. It runs with Auto Trade off and never submits orders.
      </p>
      <div className="flex items-center gap-2 text-xs text-slate-300">
        <span>{pending} tracking</span>·<span>{paper.length} finished</span>·
        <span>{gaps} discarded</span>
      </div>
      <table className="w-full text-right text-xs tabular-nums">
        <thead className="text-muted">
          <tr>
            <th className="text-left">Group</th>
            <th>Wins</th>
            <th>Return</th>
            <th>Net</th>
          </tr>
        </thead>
        <tbody>
          {["All", "Passed", "Skipped"].map((title, i) => {
            const s =
              i === 0
                ? all
                : score(paper.filter((p) => p.passed === (i === 1)));
            return (
              <tr key={title} className="border-t border-line">
                <td className="py-2 text-left">{title}</td>
                <td>
                  {s.wins}/{s.n}
                </td>
                <td>{s.cost ? pct((100 * s.net) / s.cost) : "—"}</td>
                <td className={s.net < 0 ? "text-rose-300" : "text-teal-200"}>
                  {s.n ? money(s.net) : "—"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {skipped.n > 0 && (
        <p className="rounded-lg p-3 text-xs bg-ink leading-5">
          Skipping {skipped.n} quotes{" "}
          {Math.abs(skipped.net) < 0.005
            ? "left simulated net unchanged"
            : (skipped.net < 0 ? "improved" : "reduced") +
              " simulated net by " +
              money(Math.abs(skipped.net))}
          . The check skipped {skipped.wins} winners and{" "}
          {skipped.n - skipped.wins} losses.
        </p>
      )}
      {paper.length > 0 && (
        <p className={label}>
          Latest · {paper[0].symbol} · {paper[0].contract} ·{" "}
          {paper[0].passed ? "passed" : "skipped"} · {money(paper[0].net)}
        </p>
      )}
      <details className="text-xs leading-5 text-slate-300">
        <summary className="cursor-pointer text-teal-200">
          What counts as a result?
        </summary>
        <p>
          The test samples the selected quote on each available market with
          enough history. The test records one signal per market at a time,
          enters on the next observed tick and holds to simulated expiry. Timed
          trades use the first tick at or after the duration. Feed gaps discard
          a trial. The check uses fixed quote terms and ignores execution delays
          and early sales. Markets can overlap. These are hypothetical trades,
          separate from session P&amp;L.
        </p>
        <p className="mt-2">
          Only the latest 500 results are kept on this page. Export before
          switching accounts or leaving. Clear results to start a new comparison
          after changing settings.
        </p>
      </details>
      <div className="flex gap-2">
        <button
          className="rounded-lg border border-line py-2 px-3 text-xs disabled:opacity-40"
          disabled={!paper.length}
          onClick={() => download(paper)}
        >
          Export simulation
        </button>
        <button
          className="text-xs text-muted px-2 disabled:opacity-40"
          disabled={!paper.length && !pending && !gaps}
          onClick={() => {
            if (
              window.confirm(
                "Clear simulated results and pending trials? Your trading session is unchanged.",
              )
            )
              clear();
          }}
        >
          Clear test
        </button>
      </div>
    </section>
  );
}

export function ScanSummary({
  stats: s,
  feeds,
  watched,
  signals,
  plans,
  fresh,
  passing,
  gate,
  armed,
  busy,
  feedError,
}: {
  stats: ScanStats;
  feeds: number;
  watched: number;
  signals: number;
  plans: number;
  fresh: number;
  passing: number;
  gate: number;
  armed: boolean;
  busy: boolean;
  feedError: string;
}) {
  const checked = s.below + s.capped + s.passed;
  const headline = !feeds
    ? "Waiting for live ticks"
    : !plans
      ? !signals
        ? "Waiting for a market signal"
        : "No matching contract for this duration and stake"
      : !fresh
        ? s.errors > 0 && !checked && !s.thin
          ? "No usable price yet"
          : "Waiting for a current quote"
        : passing
          ? armed
            ? "Checking qualifying prices"
            : "Quote available · Auto Trade off"
          : !checked && s.thin
            ? "Waiting for more history"
            : "No current quote clears +" + gate + "% EV";
  return (
    <div className="space-y-2 text-xs tabular-nums">
      <div className="flex justify-between gap-2">
        <span className="text-slate-300">
          {feeds}/{watched} feeds live
        </span>
        <span>
          {checked} checked · {s.passed} passed
        </span>
      </div>
      {!busy && !!watched && <p className="text-teal-200">{headline}</p>}
      <details>
        <summary className="cursor-pointer text-slate-300">
          Scan details {s.best === null ? "" : "· Best EV " + pct(s.best)}
        </summary>
        <dl className="mt-2 space-y-1.5 bg-ink p-3 rounded-lg">
          {[
            ["Quotes requested", s.attempts],
            ["Below minimum after stress", s.below],
            ["Blocked by history check", s.capped],
            ["Too little history", s.thin],
            ["Quote errors", s.errors],
            ["Expired or changed setups", s.changed],
            ["Failed fresh order check", s.refused],
          ].map(([name, n]) => (
            <div className="flex justify-between gap-2" key={name}>
              <dt>{name}</dt>
              <dd>{n}</dd>
            </div>
          ))}
        </dl>
        {(feedError || s.lastError) && (
          <p className="mt-2 break-words text-amber-200">
            Latest issue · {feedError || s.lastError}
          </p>
        )}
        <p className="mt-2 text-slate-400 leading-5">
          Counts include scans while Auto Trade is off. Repeated quotes can
          count more than once. A passing price needs a fresh check before
          purchase. Changing scan settings restarts these counts.
        </p>
      </details>
    </div>
  );
}
