import type { ReactElement } from "react";
import type {
  QuantContractKind,
  QuantDurationUnit,
  QuantFamily,
  QuantRegimeId,
} from "@/utils/quantEngineMath";

export interface QuantScannerRow {
  symbol: string;
  family: QuantFamily;
  watched: boolean;
  samples: number;
  ready: boolean;
  spot: number | null;
  atrRatio: number | null;
  diffusiveAtrRatio?: number | null;
  efficiency30: number | null;
  hurst: number | null;
  jumpCleanHurst?: number | null;
  ticksSinceJump: number | null;
  jumpHazardPct?: number | null;
  regime: QuantRegimeId | null;
  regimeLabel: string;
  posterior: number | null;
  contract: QuantContractKind | null;
  hlBarrier?: boolean;
  growthRate?: number | null;
  direction: -1 | 0 | 1;
  duration: number | null;
  unit: QuantDurationUnit | null;
  barrier: string | null;
  barrier2?: string | null;
  sigmaRealized?: number | null;
  sigmaBpv?: number | null;
  sigmaImplied?: number | null;
  pRealized: number | null;
  pImplied: number | null;
  evPct: number | null;
  evPerSec?: number | null;
  quoteAgeMs: number | null;
  historyError: string | null;
  contractError: string | null;
  quoteError: string | null;
}

interface Props {
  rows: QuantScannerRow[];
  minEv: number;
  busy: boolean;
  armed: boolean;
  paused: boolean;
  connected: boolean;
  executingSymbol: string | null;
  selectedSymbol?: string | null;
  jdTrades?: number;
  totalTrades?: number;
  onSelectSymbol?: (symbol: string) => void;
  onExecute: (symbol: string) => void;
  onToggle: (symbol: string) => void;
}

function regimeTone(regime: QuantRegimeId | null): string {
  if (regime === 1) return "border-emerald-400/40 bg-emerald-400/10 text-emerald-200";
  if (regime === 2) return "border-sky-400/40 bg-sky-400/10 text-sky-200";
  if (regime === 3) return "border-amber-400/40 bg-amber-400/10 text-amber-200";
  if (regime === 4) return "border-fuchsia-400/40 bg-fuchsia-400/10 text-fuchsia-200";
  return "border-line bg-ink/60 text-muted";
}

function fmt(value: number | null | undefined, digits = 2): string {
  return value === null || value === undefined || !Number.isFinite(value) ? "—" : value.toFixed(digits);
}

function pct(value: number | null | undefined): string {
  return value === null || value === undefined || !Number.isFinite(value)
    ? "—"
    : (value >= 0 ? "+" : "") + value.toFixed(1) + "%";
}

function directionGlyph(direction: -1 | 0 | 1): string {
  return direction > 0 ? "↑" : direction < 0 ? "↓" : "↔";
}

function contractTone(contract: QuantContractKind | null): string {
  if (contract === "NOTOUCH" || contract === "RANGE" || contract === "EXPIRYRANGE" || contract === "ACCU") {
    return "text-emerald-200";
  }
  if (contract === "ONETOUCH" || contract === "UPORDOWN" || contract === "EXPIRYMISS") {
    return "text-fuchsia-200";
  }
  if (contract === "CALL") return "text-sky-200";
  if (contract === "PUT") return "text-amber-200";
  return "text-muted";
}

export default function QuantRegimeScanner({
  rows,
  minEv,
  busy,
  armed,
  paused,
  connected,
  executingSymbol,
  selectedSymbol,
  jdTrades = 0,
  totalTrades = 0,
  onSelectSymbol,
  onExecute,
  onToggle,
}: Props): ReactElement {
  const liveRows = rows.filter((row) => row.watched && row.ready);
  const qualified = liveRows.filter((row) => row.evPct !== null && row.evPct >= minEv);
  const jdQualified = qualified.filter((row) => row.family === "jump").length;
  const warming = rows.filter((row) => row.watched && !row.ready).length;
  const jdSharePct = totalTrades > 0 ? Math.round((jdTrades / totalTrades) * 100) : null;
  const jdInBand = jdSharePct !== null && jdSharePct >= 30 && jdSharePct <= 60;
  const best = liveRows.reduce<QuantScannerRow | null>((winner, row) => {
    if (row.evPct === null) return winner;
    const score = row.evPerSec ?? row.evPct;
    const winScore = winner ? (winner.evPerSec ?? winner.evPct ?? -Infinity) : -Infinity;
    if (!winner || score > winScore) return row;
    return winner;
  }, null);

  return (
    <section className="min-w-0 rounded-lg border border-line bg-panel/60">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-3 py-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold tracking-tight text-slate-100">
              Multi-Horizon Volatility &amp; Jump-Diffusion Matrix
            </h2>
            <span className="rounded-full border border-line px-2 py-0.5 text-[8px] uppercase tracking-widest text-muted">
              {rows.filter((row) => row.watched).length}/{rows.length} watched
            </span>
          </div>
          <p className="mt-1 max-w-2xl text-[10px] leading-relaxed text-muted">
            Scans 5t–20t &amp; 15s–60s horizons across 1HZ10V–1HZ100V &amp; JD10–JD100 (Bipower diffusive σ vs implied σ, Merton jump hazard λT, and fair 30%–60% JD* capital routing).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={
              "rounded-full border px-2.5 py-1 font-mono text-[9px] font-semibold tracking-wide " +
              (jdSharePct === null
                ? "border-sky-400/40 bg-sky-400/10 text-sky-200"
                : jdInBand || totalTrades < 3
                  ? "border-emerald-400/50 bg-emerald-400/10 text-emerald-200"
                  : "border-amber-400/40 bg-amber-400/10 text-amber-200")
            }
          >
            {jdSharePct === null
              ? "JD* TARGET 30–60%"
              : "JD* SHARE " + jdSharePct + "% (" + jdTrades + "/" + totalTrades + ")"}
          </span>
          <span
            className={
              "rounded-full border px-2.5 py-1 text-[9px] font-semibold tracking-wide " +
              (qualified.length > 0
                ? "border-emerald-400/50 bg-emerald-400/10 text-emerald-200"
                : "border-amber-400/40 bg-amber-400/10 text-amber-200")
            }
          >
            {qualified.length > 0
              ? qualified.length +
                " +EV SETUP" +
                (qualified.length === 1 ? "" : "S") +
                (jdQualified > 0 ? " (" + jdQualified + " JD*)" : "")
              : "SCANNING SURFACE FOR +EV"}
          </span>
          <span
            className={
              "rounded-full border px-2.5 py-1 text-[9px] font-semibold tracking-wide " +
              (armed
                ? "border-accent/50 bg-accent/10 text-accent"
                : paused
                  ? "border-danger/40 bg-danger/10 text-danger"
                  : "border-line bg-ink/60 text-muted")
            }
          >
            {paused ? "BREAKER PAUSED" : armed ? "HARVESTER ARMED" : "MANUAL / DISARMED"}
          </span>
        </div>
      </div>

      {!connected ? (
        <p className="mx-3 mt-3 rounded border border-amber-400/30 bg-amber-400/5 px-3 py-2 text-[10px] text-amber-200">
          Connect Deriv to begin staggered 120-tick seeding across all 10 indices (5 × 1HZ + 5 × JD). No proposal or buy request is sent while disconnected.
        </p>
      ) : null}
      {warming > 0 ? (
        <p className="mx-3 mt-3 text-[9px] text-muted">
          {warming} watched market{warming === 1 ? " is" : "s are"} warming to the 101-sample Hurst &amp; N₀=20 Bayesian shrinkage window.
        </p>
      ) : null}

      <div className="overflow-x-auto p-2">
        <table className="w-full min-w-[980px] border-separate border-spacing-y-1 text-left text-[10px]">
          <thead className="text-[8px] uppercase tracking-widest text-muted">
            <tr>
              <th className="sticky left-0 z-10 bg-panel px-2 py-1">Symbol / Spot</th>
              <th className="px-2 py-1">On</th>
              <th className="px-2 py-1">Diffusive σ / ATR</th>
              <th className="px-2 py-1">Jump Hazard / H</th>
              <th className="px-2 py-1">Regime</th>
              <th className="px-2 py-1">Optimal Horizon &amp; Strategy</th>
              <th className="px-2 py-1">P<sub>real</sub> / P<sub>imp</sub> (σ<sub>imp</sub>)</th>
              <th className="px-2 py-1">EV &amp; EV/E[τ]</th>
              <th className="px-2 py-1 text-right">Action</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const readyForAction =
                row.watched && row.ready && row.evPct !== null && row.evPct >= minEv && row.pRealized !== null;
              const canExecute = connected && readyForAction && !busy && !paused;
              const error = row.quoteError ?? row.contractError ?? row.historyError;
              const isSelected = selectedSymbol === row.symbol;
              const displayRatio = row.family === "jump" ? (row.diffusiveAtrRatio ?? row.atrRatio) : row.atrRatio;
              const displayHurst = row.family === "jump" ? (row.jumpCleanHurst ?? row.hurst) : row.hurst;
              const displaySigma = row.family === "jump" ? (row.sigmaBpv ?? row.sigmaRealized) : row.sigmaRealized;
              return (
                <tr
                  key={row.symbol}
                  onClick={() => onSelectSymbol?.(row.symbol)}
                  className={
                    "cursor-pointer align-top transition-colors " +
                    (isSelected
                      ? "bg-accent/[0.08]"
                      : row.watched
                        ? "bg-ink/40 hover:bg-ink/60"
                        : "bg-ink/10 opacity-60")
                  }
                >
                  <td className="sticky left-0 z-10 rounded-l border-y border-l border-line bg-ink/95 px-2 py-2">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-[11px] font-semibold text-slate-100">{row.symbol}</span>
                      <span
                        className={
                          "rounded border px-1 py-0.5 text-[7px] uppercase tracking-wide " +
                          (row.family === "jump"
                            ? "border-amber-400/40 bg-amber-400/10 text-amber-200"
                            : "border-line text-muted")
                        }
                      >
                        {row.family}
                      </span>
                    </div>
                    <p className="mt-0.5 font-mono text-[10px] text-muted">
                      {row.spot === null ? "—" : row.spot.toFixed(3)}
                    </p>
                    {error ? (
                      <p className="mt-0.5 max-w-[140px] truncate text-[8px] text-danger" title={error}>
                        {error}
                      </p>
                    ) : null}
                  </td>
                  <td className="border-y border-line px-2 py-2" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      checked={row.watched}
                      onChange={() => onToggle(row.symbol)}
                      disabled={busy}
                      aria-label={"Watch " + row.symbol}
                      className="h-3.5 w-3.5 accent-emerald-400 disabled:opacity-40"
                    />
                  </td>
                  <td className="border-y border-line px-2 py-2 font-mono text-slate-200">
                    <p>
                      {row.family === "jump" ? "dATR " : "ATR "}
                      {fmt(displayRatio)}
                    </p>
                    <p className="text-[8px] text-muted">
                      {displaySigma
                        ? (row.family === "jump" ? "σ_diff " : "σ_real ") + displaySigma.toFixed(3)
                        : row.samples + "/150t"}
                    </p>
                  </td>
                  <td className="border-y border-line px-2 py-2 font-mono text-slate-200">
                    <p>
                      {fmt(row.efficiency30)} / {fmt(displayHurst)}
                    </p>
                    {row.family === "jump" ? (
                      <p className="text-[8px] text-amber-200/90">
                        λT {(row.jumpHazardPct ?? 0.83).toFixed(2)}% ·{" "}
                        {row.ticksSinceJump === null ? "inter-jump" : "+" + row.ticksSinceJump + "t"}
                      </p>
                    ) : (
                      <p className="text-[8px] text-muted">continuous GBM</p>
                    )}
                  </td>
                  <td className="border-y border-line px-2 py-2">
                    {row.regime ? (
                      <span
                        className={
                          "inline-flex items-center gap-1 rounded border px-1.5 py-1 text-[8px] font-semibold tracking-wide " +
                          regimeTone(row.regime)
                        }
                      >
                        {row.regimeLabel}
                        <span className="opacity-70">
                          {row.posterior === null ? "" : Math.round(row.posterior * 100) + "%"}
                        </span>
                      </span>
                    ) : (
                      <span className="text-[9px] text-muted">
                        {row.ready ? "NO ACTIVE REGIME" : "WARMING " + row.samples + "/150"}
                      </span>
                    )}
                  </td>
                  <td className="border-y border-line px-2 py-2">
                    {row.contract && row.duration !== null && row.unit !== null ? (
                      <div className="space-y-0.5">
                        <p className={"font-mono text-[10px] font-semibold " + contractTone(row.contract)}>
                          {row.contract}
                          {row.hlBarrier ? " (HL)" : ""}{" "}
                          <span className="text-muted">
                            · {row.contract === "ACCU" ? "g=" + Math.round((row.growthRate ?? 0.03) * 100) + "%" : directionGlyph(row.direction)}{" "}
                            {row.duration}
                            {row.unit}
                          </span>
                        </p>
                        {row.contract === "ACCU" ? (
                          <p className="font-mono text-[8px] text-emerald-300/80">limit TP +24% · calm corridor</p>
                        ) : row.barrier && row.barrier2 ? (
                          <p className="font-mono text-[8px] text-muted">
                            corridor {row.barrier} / {row.barrier2}
                          </p>
                        ) : row.barrier ? (
                          <p className="font-mono text-[8px] text-muted">
                            {row.hlBarrier ? "ITM floor " : "barrier "}
                            {row.barrier}
                          </p>
                        ) : (
                          <p className="text-[8px] text-muted">
                            {row.unit === "s" ? "intraday early-harvest" : "spot expiry"}
                          </p>
                        )}
                      </div>
                    ) : (
                      <span className="text-[9px] text-muted">—</span>
                    )}
                  </td>
                  <td className="border-y border-line px-2 py-2 font-mono text-slate-200">
                    <p>
                      {row.pRealized === null ? "—" : row.pRealized.toFixed(3)} /{" "}
                      {row.pImplied === null ? "—" : row.pImplied.toFixed(3)}
                    </p>
                    <p className="text-[8px] text-muted">
                      {row.sigmaImplied
                        ? "σ_imp " + row.sigmaImplied.toFixed(3)
                        : row.quoteAgeMs === null
                          ? "proposal pending"
                          : "quote " + Math.max(0, Math.round(row.quoteAgeMs / 1000)) + "s old"}
                    </p>
                  </td>
                  <td className="border-y border-line px-2 py-2">
                    <span
                      className={
                        "inline-flex min-w-[58px] justify-center rounded border px-2 py-0.5 font-mono text-[10px] font-semibold " +
                        (row.evPct === null
                          ? "border-line bg-ink/60 text-muted"
                          : row.evPct >= minEv
                            ? "border-emerald-400/50 bg-emerald-400/10 text-emerald-200"
                            : row.evPct >= 0
                              ? "border-amber-400/40 bg-amber-400/10 text-amber-200"
                              : "border-danger/50 bg-danger/10 text-danger")
                      }
                    >
                      {pct(row.evPct)}
                    </span>
                    {row.evPerSec !== null && row.evPerSec !== undefined ? (
                      <p className="mt-0.5 font-mono text-[8px] text-muted">
                        {(row.evPerSec >= 0 ? "+" : "") + row.evPerSec.toFixed(2)}%/s
                      </p>
                    ) : null}
                  </td>
                  <td
                    className="rounded-r border-y border-r border-line px-2 py-2 text-right"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => onExecute(row.symbol)}
                      disabled={!canExecute || executingSymbol === row.symbol}
                      className="rounded border border-emerald-400/40 bg-emerald-400/10 px-2 py-1 text-[9px] font-semibold text-emerald-200 transition hover:bg-emerald-400/20 disabled:cursor-not-allowed disabled:opacity-30"
                    >
                      {executingSymbol === row.symbol ? "Executing…" : "Execute Setup"}
                    </button>
                    {row.evPct !== null && row.evPct < minEv ? (
                      <p className="mt-1 text-[8px] text-muted">below +{minEv.toFixed(1)}% gate</p>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-3 py-2 text-[9px] text-muted">
        <p>
          Ranks setups by <span className="font-mono text-slate-200">EV / E[τ]</span> (expected value per second of expected holding time).
          Pre-buy proposal must clear +{minEv.toFixed(1)}% EV.
        </p>
        <p className="font-mono">
          {best && best.evPct !== null
            ? "Top EV/E[τ]: " +
              best.symbol +
              " " +
              pct(best.evPct) +
              (best.evPerSec !== null && best.evPerSec !== undefined ? " (" + best.evPerSec.toFixed(2) + "%/s)" : "")
            : "No usable proposal yet"}
        </p>
      </div>
    </section>
  );
}
