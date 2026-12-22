import { useEffect, useRef, useState } from "react";
import type { Account, DerivSession, SymbolInfo } from "@/deriv";
import { analyze, catalog, checkRefresh, finalProfit, requests, validateOrder } from "@/utils/certificate";
import type { Book } from "@/utils/certificate";

interface Props {
  session: DerivSession | null;
  account?: Account;
  accounts: Account[];
  symbols: SymbolInfo[];
  balance: number | null;
  currency: string;
  switchAccount: (id: string) => void;
  busy: { current: boolean };
}

const panel = "rounded-xl border border-line bg-panel p-4 space-y-3";
const input = "w-full rounded border border-line bg-ink p-2 text-sm";
const button = "rounded border border-line px-3 py-2 text-sm disabled:opacity-40";
const money = (c: number) => (c/100).toFixed(2);
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const errorText = (e: unknown) => e instanceof Error ? e.message : "Request failed.";

export default function CertificatePage(props: Props) {
  const { session, account, accounts, symbols, balance, currency, busy } = props;
  const latest = useRef(props);
  latest.current = props;
  const [symbol, setSymbol] = useState("R_100");
  const [codes, setCodes] = useState("M0 M1 M3 U7");
  const [stake, setStake] = useState("0.35");
  const [book, setBook] = useState<Book>();
  const [status, setStatus] = useState("Review quotes before placing a round.");
  const [running, setRunning] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const [confirm, setConfirm] = useState("");
  const lock = "certificate.pending." + account?.id;
  const [pending, setPending] = useState(() => localStorage.getItem(lock));
  const connected = session && account && session.accountId === account.id;
  const real = account?.kind === "real";
  function record(line: string) { setLog(prev => [line,...prev].slice(0,100)); }
  function clear() { setConfirm(""); setBook(undefined); setStatus("Request new quotes."); }
  useEffect(() => {
    function warn(e: BeforeUnloadEvent) {
      if (busy.current) { e.preventDefault(); e.returnValue = true; }
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  async function run(order: boolean) {
    if (busy.current || !session || !account) return;
    busy.current = true;
    setRunning(true);
    setConfirm("");
    setBook(undefined);
    try {
      function check() {
        const p = latest.current;
        if (!session || !account || p.session !== session || session.accountId !== account.id ||
            p.account?.id !== account.id || p.account.kind !== account.kind ||
            p.currency !== "USD" || account.currency !== "USD" ||
            !p.symbols.some(s => s.symbol === symbol && s.family !== "step"))
          throw Error("Connect a USD account and select an available digit market.");
      }
      check();
      const inputs = requests(codes,symbol,stake);
      if (order && (!book || inputs.length > 4 || (real && confirm !== "REAL")))
        throw Error("Review up to four legs and confirm the account.");
      setStatus("Requesting one-tick quotes…");
      const quotes = [];
      if (inputs.length <= 4) quotes.push(...await session.quoteBundle(inputs));
      else for (const item of inputs) {
        check();
        setStatus("Sequential scan · " + (quotes.length+1) + " / " + inputs.length);
        quotes.push(await session.quote(item));
      }
      check();
      const fresh = analyze(inputs, quotes);
      if (!order || !book) {
        setBook(fresh);
        setStatus(new Date().toLocaleTimeString() + " · Indicative quotes. Prices refresh before purchase.");
        return;
      }
      checkRefresh(book, fresh);
      validateOrder(fresh,latest.current.balance);
      if (localStorage.getItem(lock)) throw Error("Check outstanding orders first.");
      const stamp = new Date().toISOString() + " " + symbol + " " + codes + " USD " + money(fresh.cost);
      const ids: number[] = [];
      function persist() {
        const note = stamp + " · IDs " + (ids.join(", ") || "unconfirmed");
        localStorage.setItem(lock,note);
        setPending(note);
      }
      persist();
      record(stamp);
      setStatus("Purchasing once. Waiting for final contract reports…");
      const results = await Promise.allSettled(fresh.rows.map(async r => {
        const id = await session.buy(r.id,r.c/100);
        ids.push(id);
        record(r.name + " · " + id + " purchased");
        persist();
        for (let i=0; i<12; i++) {
          await delay(1500);
          if (session.accountId !== account.id) break;
          const profit = finalProfit(await session.contractSnapshot(id),id);
          if (profit !== null) {
            record(r.name + " · " + id + " settled USD " + profit.toFixed(2));
            return profit;
          }
        }
        throw Error("No final report for " + id);
      }));
      let pnl = 0;
      for (const result of results) {
        if (result.status === "rejected") record("Check statement · " + errorText(result.reason));
        else pnl += result.value;
      }
      if (results.some(r => r.status === "rejected") || new Set(ids).size !== fresh.rows.length)
        throw Error("Incomplete round. Check every leg in Deriv before clearing the lock.");
      localStorage.removeItem(lock);
      setPending(null);
      const summary = "Settled · net USD " + pnl.toFixed(2);
      record(summary);
      setStatus(summary);
    } catch (e) { setStatus(errorText(e)); }
    finally { busy.current = false; setRunning(false); }
  }

  return <main className="mx-auto max-w-6xl space-y-4 p-4">
    <div className="text-xs uppercase tracking-widest text-accent">15 / Certificate · One tick</div>
    <h2 className="text-2xl font-semibold">Digit basket desk</h2>
    <p className="text-sm text-slate-300">Each leg is a separate purchase. Fills can split across ticks or fail individually. You can lose the entire cost. No automatic retries.</p>
    <div className="grid gap-4 lg:grid-cols-[1fr_1.5fr]">
      <fieldset disabled={running} className={panel}>
        <h3 className="font-semibold">01 · Build a basket</h3>
        {!connected ? <p>Use Connect above to request prices.</p> :
          <select aria-label="Account" className={input} value={account.id} onChange={e=>props.switchAccount(e.target.value)}>
            {accounts.map(a=><option key={a.id} value={a.id}>{a.kind.toUpperCase()} · {a.id} · {a.currency}</option>)}
          </select>}
        <label className="block text-sm">Market
          <select className={input} value={symbol} onChange={e=>{clear();setSymbol(e.target.value);}}>
            <option value="">Select market</option>
            {symbols.filter(s=>s.family!=="step").map(s=><option key={s.symbol} value={s.symbol}>{s.name} · {s.symbol}</option>)}
          </select>
        </label>
        <label className="block text-sm">USD per leg<input className={input} inputMode="decimal" value={stake} onChange={e=>{clear();setStake(e.target.value);}} /></label>
        <label className="block text-sm">Legs<textarea className={input} value={codes} onChange={e=>{clear();setCodes(e.target.value);}} /></label>
        <p className="text-xs text-slate-300">M = Matches · D = Differs · U = Under · O = Over. U7 covers 0 through 6. Up to four legs for orders. Larger scans are sequential and for review only.</p>
        <div className="flex flex-wrap gap-2">
          <button className={button} onClick={()=>{clear();setCodes("M0 M1 M3 U7");}}>Mesh example</button>
          <button className={button} onClick={()=>{clear();setCodes(catalog.join(" "));}}>All 38</button>
          <button className={button+" text-accent"} disabled={!connected} onClick={()=>void run(false)}>Get quotes</button>
        </div>
        <p role="status" className="text-sm text-amber-200">{status}</p>
      </fieldset>
      <section className={panel}>
        <h3 className="font-semibold">02 · Review exposure</h3>
        {!book ? <p className="text-sm text-muted">The ten outcomes and payout check appear here after pricing.</p> : <>
          <p>{symbol} · {account?.kind.toUpperCase()} · {account?.id} · USD {money(book.cost)} total</p>
          <div className="max-h-44 overflow-auto font-mono text-xs">
            {book.rows.map(r=><div key={r.name} className="flex justify-between border-b border-line py-1"><span>{r.name}</span><span>Cost {money(r.c)} · Gross {money(r.g)}</span></div>)}
          </div>
          <p className="text-sm">Net USD if all legs settle on the same digit</p>
          <div className="grid grid-cols-5 gap-2 text-center font-mono text-xs">{book.net.map((v,i)=>
            <div key={i} className="rounded bg-ink py-2">{i}<div className={v<0?"text-danger":"text-accent"}>{money(v)}</div></div>)}</div>
          <p className="text-sm">Uniform-digit mean USD {(book.mean/100).toFixed(3)} · Worst case with split fills −{money(book.cost)} USD</p>
          {book.witness ? <details className="text-sm"><summary>No guaranteed positive basket at these ratios</summary>
            <p>One hypothetical distribution makes every leg break even or lose on average. This rules out an all-digit profit for any nonnegative blend. It is not a forecast.</p>
            <p>Digits 0–9, rounded down (%) · {book.witness.join(" · ")}</p></details> :
            <p className="text-amber-300">Inconsistent prices. Review only. Quotes may be stale or erroneous.</p>}
          {book.witness && book.rows.length<=4 && !pending && <>
            {real && <label className="block text-danger">Real money at risk. Type REAL to enable this purchase.
              <input className={input} autoComplete="off" value={confirm} onChange={e=>setConfirm(e.target.value)}/></label>}
            <button className={button+(real?" text-danger":" text-accent")} disabled={!connected || running || (real && confirm!=="REAL") || balance===null || balance*100+1e-6<book.cost}
              onClick={()=>void run(true)}>Buy once · {real?"REAL":"DEMO"} · USD {money(book.cost)}</button>
          </>}
        </>}
      </section>
    </div>
    <section className={panel}>
      <h3>03 · Account session log</h3>
      {pending && !running && <div className="text-amber-200">Unresolved · {pending}
        <button className={button} onClick={()=>{
          if (window.confirm("Have you verified every order and settlement in your Deriv statement? This only clears the local lock.")) {
            localStorage.removeItem(lock); setPending(null); clear();
          }
        }}>I reconciled this round</button></div>}
      {log.length===0 && <p className="text-sm text-muted">No executions recorded in this view.</p>}
      {log.map((l,i)=><div className="break-words font-mono text-xs" key={i}>{l}</div>)}
    </section>
  </main>;
}
