import { useState } from "react";
import type { DerivSession, SymbolInfo } from "@/deriv";
import {
  decimalsFromPip,
  digitFromQuote,
  step1LegRequest,
  tierTailShort,
  TIER_MULTIPLE,
} from "@/utils/paroliMath";
import {
  cash,
  cents,
  interval,
  replaySniper,
  sampleDigits,
  type StudyConfig,
} from "@/utils/paroliStudy";

const pct = (n: number) => (100 * n).toFixed(1) + "%";
type Props = {
  config: StudyConfig;
  session: DerivSession | null;
  symbols: SymbolInfo[];
  disabled: boolean;
  account: string;
};
export default function ParoliReplay({
  config: c,
  session,
  symbols,
  disabled,
  account,
}: Props) {
  const [market, setMarket] = useState("1HZ75V");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [report, setReport] = useState<{
    key: string;
    title: string;
    result: ReturnType<typeof replaySniper>;
    rates: { over: number; under: number };
    synthetic: boolean;
  }>();
  const key = JSON.stringify([market, c, account]);
  const shown = report?.key === key ? report : null;
  const late = shown?.result.late;
  async function run(synthetic: boolean) {
    setError("");
    setLoading(true);
    setReport(undefined);
    try {
      const rate = Math.round(c.base * TIER_MULTIPLE[c.tier]) / c.base;
      const rates = { over: rate, under: rate };
      let digits: number[];
      if (synthetic) digits = sampleDigits();
      else {
        const info = symbols.find((s) => s.symbol === market);
        if (!session?.live || !info || session.accountId !== account)
          throw Error("Connect and select a supported symbol.");
        const ticks = await session.history(market, 5000, "ticks");
        const precision = decimalsFromPip(info.pip);
        digits = ticks.map((tick, i) => {
          const d = digitFromQuote(tick.quote, precision);
          if (
            d === null ||
            !Number.isFinite(tick.epoch) ||
            tick.epoch <= 0 ||
            tick.quote <= 0 ||
            (i > 0 && tick.epoch <= ticks[i - 1].epoch)
          )
            throw Error("Tick history is incomplete or out of order.");
          return d;
        });
        for (const side of ["over", "under"] as const) {
          if (c.direction !== "both" && c.direction !== side) continue;
          if (session.accountId !== account) throw Error("Account changed.");
          const { contract, barrier, stake } = step1LegRequest(
            c.tier,
            side,
            c.base / 100,
          );
          const q = await session.quote({
            symbol: market,
            contract,
            barrier,
            stake,
            duration: 1,
            durationUnit: "t",
            currency: "USD",
          });
          if (
            !Number.isFinite(q.payout) ||
            q.payout <= q.ask ||
            q.ask !== stake
          )
            throw Error("Invalid quote. Try again.");
          rates[side] = cents(q.payout) / c.base;
        }
      }
      setReport({
        key,
        rates,
        synthetic,
        title:
          (synthetic ? "Simulated digits" : market + " · current prices") +
          " · " +
          digits.length +
          " ticks",
        result: replaySniper(digits, rates, c),
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not run replay.");
    } finally {
      setLoading(false);
    }
  }
  return (
    <section className="min-w-0 rounded-xl border border-line bg-panel p-4 text-sm text-slate-200 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold">Entry test</h2>
        <span className="text-xs text-teal-200">No orders</span>
      </div>
      <p className="text-xs leading-5 text-slate-300">
        After {c.threshold} misses, does the next digit cover the price? Test
        the {c.tier}% tier on one market, then compare three ways to use the
        same wins.
      </p>
      <div className="flex gap-2 flex-wrap">
        <select
          aria-label="Replay market"
          className="rounded-lg border border-line bg-ink p-2"
          value={market}
          disabled={loading}
          onChange={(e) => {
            setMarket(e.target.value);
            setError("");
          }}
        >
          {Array.from(new Set(["1HZ75V", ...symbols.map((s) => s.symbol)])).map(
            (s) => (
              <option key={s}>{s}</option>
            ),
          )}
        </select>
        <button
          disabled={!session || disabled || loading}
          onClick={() => void run(false)}
          className="flex-1 rounded-lg bg-teal-300 px-3 py-2 font-semibold text-slate-950 disabled:opacity-40"
        >
          {loading ? "Checking…" : "Test history"}
        </button>
        <button
          disabled={disabled || loading}
          onClick={() => void run(true)}
          className="rounded-lg border border-slate-600 p-2 disabled:opacity-40"
        >
          Try example
        </button>
      </div>
      {!session && (
        <p className="text-xs text-muted">
          Connect to test up to 5,000 Deriv ticks. The example uses simulated
          digits and illustrative prices.
        </p>
      )}
      {error && (
        <p role="alert" className="text-rose-300">
          {error}
        </p>
      )}
      {shown && late && (
        <div className="space-y-3 text-xs">
          <p className="font-semibold text-teal-200">{shown.title}</p>
          <div className="grid grid-cols-2 gap-2">
            {[shown.result.early, late].map((v, i) => (
              <div key={i} className="rounded-lg bg-ink p-3">
                <span className="text-muted">
                  {i ? "Later half" : "Earlier half"}
                </span>
                <p className="my-1 text-base font-semibold">
                  {v.count ? pct(v.hits / v.count) : "—"}{" "}
                  <span className="text-xs font-normal">
                    {v.hits}/{v.count}
                  </span>
                </p>
                <p>
                  {v.count
                    ? "95% range " +
                      interval(v.hits, v.count).map(pct).join(" – ")
                    : "No entries"}
                </p>
                {v.blocked > 0 && <p>{v.blocked} filtered on cost</p>}
              </div>
            ))}
          </div>
          {(["over", "under"] as const)
            .filter((t) => c.direction === "both" || c.direction === t)
            .map((t) => (
              <p key={t}>
                {tierTailShort(c.tier, t)} ·{" "}
                {cash(Math.round(shown.rates[t] * c.base))} gross ·{" "}
                {pct(1 / shown.rates[t])} break-even · later{" "}
                {late.bySide[t].hits}/{late.bySide[t].n} hits
              </p>
            ))}
          {late.count > 0 && (
            <>
              <table className="w-full text-right tabular-nums">
                <caption className="text-left text-slate-400 pb-2">
                  Later half · {late.count} matched starts
                </caption>
                <thead>
                  <tr>
                    <th className="text-left">Exit</th>
                    <th>Net</th>
                    <th>Max dip</th>
                    <th>Profitable</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(late.strategies).map(([style, r]) => (
                    <tr className="border-t border-line" key={style}>
                      <td className="text-left py-2">{style}</td>
                      <td
                        className={
                          r.net < 0 ? "text-rose-300" : "text-teal-200"
                        }
                      >
                        {cash(r.net)}
                      </td>
                      <td>{cash(r.draw)}</td>
                      <td>{pct(r.positive / late.count)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-amber-200">
                {shown.synthetic ? "Simulation only. " : ""}
                {late.strategies.Bank.net <= 0
                  ? "First trades did not earn a net profit in the later half."
                  : "First trades were profitable in this sample. That result may not persist."}
              </p>
            </>
          )}
          <details>
            <summary className="cursor-pointer text-teal-200">
              How the test works
            </summary>
            <p className="mt-2 leading-5">
              The scanner uses past digits only, including its repeat filter.
              Each start reserves the next three ticks. Bank stops after one.
              Protect uses the selected reserve. Full roll risks the whole
              payout. Each starts from zero with the same target and price
              filter. This isolates burst results without session stops,
              execution delays or Classic routing. Prices scale from one quote
              per side. Historical fills can differ. Wilson ranges assume
              independent entries and do not correct for repeated searches. No
              result starts trading.
            </p>
          </details>
        </div>
      )}
    </section>
  );
}
