import { useState, useRef, useEffect } from "react";
import { type Basket, type Idea, type Prices, nameOf } from "@/utils/genesis";
import {
  savant,
  starters,
  endpoint,
  snapshot,
  messages,
  askProvider,
  checkReply,
  handoff,
  redact,
  type Turn,
} from "@/utils/genesisBrain";

const btn =
  "rounded-lg border border-slate-700 px-3 py-2 text-xs font-medium hover:border-violet-300 disabled:opacity-40";
const input =
  "mt-1 block w-full min-w-0 rounded-lg border border-slate-700 bg-ink px-3 py-2.5 text-base text-slate-100 focus:border-violet-300";
const hint = "text-xs leading-5 text-slate-400";
const cash = (c: number, precision = 2) =>
  (c < 0 ? "−" : "") + "$" + (Math.abs(c) / 100).toFixed(precision);

function Copy({
  label,
  value,
  done,
  disabled,
  onCopy,
}: {
  label: string;
  value: string;
  done: string;
  disabled?: boolean;
  onCopy?: () => void;
}) {
  const [state, setState] = useState("");
  useEffect(() => setState(""), [value]);
  return (
    <div className="space-y-2">
      <button
        className={btn + " text-violet-200 w-full"}
        disabled={disabled}
        onClick={async () => {
          onCopy?.();
          try {
            await navigator.clipboard.writeText(value);
            setState("copied");
          } catch {
            setState("manual");
          }
        }}
      >
        {label}
      </button>
      <div role="status" className={hint}>
        {state === "copied" ? (
          done
        ) : state === "manual" ? (
          <label>
            Press and hold to copy this text.
            <textarea
              className={input}
              readOnly
              value={value}
              rows={4}
              onFocus={(e) => e.target.select()}
            />
          </label>
        ) : null}
      </div>
    </div>
  );
}

function Result({ turn }: { turn: Turn }) {
  const b = turn.check.basket;
  return (
    <article className="rounded-xl bg-ink p-3 space-y-3 text-sm [overflow-wrap:anywhere]">
      <p className="text-violet-200 whitespace-pre-wrap">{turn.question}</p>
      <p className="whitespace-pre-wrap leading-6">{turn.answer}</p>
      <div className="rounded-lg border border-line p-3 space-y-2">
        <p className="text-xs text-slate-300">{turn.context.source}</p>
        {b ? (
          <>
            <h4 className="font-semibold">Genesis checked the payouts</h4>
            <p className="text-xs">
              {b.legs
                .map((l) => nameOf(l.code) + " " + cash(l.cost))
                .join(" + ")}{" "}
              · {cash(b.cost)} total
            </p>
            <div className="grid grid-cols-5 gap-1">
              {b.net.map((v, d) => (
                <div
                  key={d}
                  className={
                    "rounded-md bg-panel text-center py-1 text-[11px] " +
                    (v < 0
                      ? "text-rose-300"
                      : v > 0
                        ? "text-teal-300"
                        : "text-slate-400")
                  }
                >
                  <div className="font-bold">{d}</div>
                  {cash(v)}
                </div>
              ))}
            </div>
            <p>
              {b.hits}/10 digits win · Worst loss {cash(b.loss)}
            </p>
            <p className={b.sum < 0 ? "text-rose-300" : "text-slate-200"}>
              Average per round {cash(b.sum / 10, 3)}
            </p>
            <p className={hint}>
              Assumes equally likely digits on one shared tick. Separate orders
              can settle on different ticks. Only this basket’s arithmetic was
              checked.
            </p>
          </>
        ) : (
          <p className="text-amber-200">{turn.check.note}</p>
        )}
      </div>
      <Copy
        label="Copy for Astra"
        value={handoff(turn)}
        done="Copied. Paste it into your ChatGPT chat with Astra."
      />
    </article>
  );
}

export default function GenesisBrain({
  book,
  idea,
  result,
  loading,
}: {
  book: Prices;
  idea: Idea;
  result: Basket | null;
  loading: boolean;
}) {
  const [custom, setCustom] = useState(false);
  const [base, setBase] = useState(savant.base);
  const [model, setModel] = useState(savant.model);
  const [key, setKey] = useState("");
  const [question, setQuestion] = useState(starters[0][1]);
  const [history, setHistory] = useState<Turn[]>([]);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [paste, setPaste] = useState("");
  const [copied, setCopied] = useState<{
    book: Prices;
    context: Turn["context"];
    question: string;
  } | null>(null);
  const active = useRef<AbortController | null>(null);
  const last = useRef<HTMLDivElement>(null);
  const url = endpoint(base);
  const context = snapshot(book, idea, result);
  const prompt = redact(question.trim(), key.trim());
  const chat = messages(context, history, prompt);
  const preview = redact(
    chat.map((m) => m.role.toUpperCase() + "\n" + m.content).join("\n\n"),
    key.trim(),
  );
  const blocked = loading || busy || !prompt || prompt !== question.trim();

  function cancel() {
    active.current?.abort();
    active.current = null;
    setBusy(false);
  }
  useEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    [],
  );
  function reset() {
    cancel();
    setHistory([]);
    setKey("");
    setProblem("");
    setPaste("");
    setCopied(null);
    setQuestion(starters[0][1]);
  }
  function add(
    answer: string,
    request: { context: Turn["context"]; question: string; book: Prices },
  ) {
    const turn = {
      context: request.context,
      question: request.question,
      answer,
      check: checkReply(answer, request.book, request.context.cap),
    };
    setHistory((h) => [...h.slice(-7), turn]);
    setQuestion("");
    setProblem("");
    setPaste("");
    setCopied(null);
    requestAnimationFrame(() =>
      last.current?.scrollIntoView({ block: "start" }),
    );
  }
  async function send() {
    if (!url || blocked || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setProblem("");
    const timeout = setTimeout(() => controller.abort(), 90000);
    try {
      const reply = await askProvider(
        url,
        model,
        key.trim(),
        chat,
        controller.signal,
      );
      if (active.current === controller && !controller.signal.aborted)
        add(reply, { book, question: prompt, context });
    } catch (e) {
      if (active.current === controller)
        setProblem(
          controller.signal.aborted
            ? "The request timed out. Your provider may still bill it."
            : e instanceof Error
              ? e.message
              : "Couldn’t get a reply.",
        );
    } finally {
      clearTimeout(timeout);
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <details className="group min-w-0 rounded-2xl border border-violet-400/30 bg-violet-400/5">
      <summary className="cursor-pointer list-none flex items-center justify-between gap-3 p-4">
        <span>
          <span className="block font-semibold text-violet-100">
            Strategy Brain
          </span>
          <span className="block text-xs text-slate-300 mt-1">
            Ask in your own words. The site briefing is built in.
          </span>
        </span>
        <span
          className="text-violet-200 text-xl group-open:rotate-180"
          aria-hidden
        >
          ⌄
        </span>
      </summary>
      <div className="p-3 pt-0 sm:p-5 sm:pt-0 space-y-4 min-w-0 text-sm">
        <div className="space-y-3 rounded-xl bg-panel border border-line p-3">
          <label className="block">
            AI provider
            <select
              className={input}
              disabled={busy}
              value={custom ? "custom" : "subq"}
              onChange={(e) => {
                const other = e.target.value === "custom";
                reset();
                setCustom(other);
                setBase(other ? "" : savant.base);
                setModel(other ? "" : savant.model);
              }}
            >
              <option value="subq">SubQ Savant</option>
              <option value="custom">Custom · OpenAI compatible</option>
            </select>
          </label>
          {custom && (
            <>
              <label className="block">
                Base URL
                <input
                  className={input}
                  type="url"
                  disabled={busy}
                  autoComplete="off"
                  placeholder="https://provider.example/v1"
                  value={base}
                  onChange={(e) => {
                    reset();
                    setBase(e.target.value);
                  }}
                />
              </label>
              <label className="block">
                Model ID
                <input
                  className={input}
                  disabled={busy}
                  autoComplete="off"
                  placeholder="Your provider’s model name"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                />
              </label>
            </>
          )}
          <label className="block">
            AI provider API key
            <input
              type="password"
              className={input}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              disabled={busy || !url}
              value={key}
              onChange={(e) => {
                setKey(e.target.value);
                setProblem("");
              }}
              placeholder="Never use your Deriv token"
            />
          </label>
          <p className={hint + " [overflow-wrap:anywhere]"}>
            {url ? (
              <>
                Your key goes directly to{" "}
                <strong className="text-slate-200">{new URL(url).host}</strong>.
                Use a trusted provider and a limited key. This page keeps it in
                memory only.
              </>
            ) : (
              "Use a trusted HTTPS Chat Completions address without query parameters."
            )}
          </p>
          {(history.length > 0 || key) && (
            <button className={btn} onClick={reset}>
              Clear key and chat
            </button>
          )}
        </div>
        {history.length > 1 && (
          <details>
            <summary className="cursor-pointer text-violet-200">
              Earlier replies ({history.length - 1})
            </summary>
            <div className="space-y-3 mt-2">
              {history.slice(0, -1).map((turn, i) => (
                <Result key={i} turn={turn} />
              ))}
            </div>
          </details>
        )}
        <div ref={last} className="scroll-mt-3">
          {history.length > 0 && <Result turn={history[history.length - 1]} />}
        </div>
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            {starters.map(([name, text]) => (
              <button
                disabled={busy}
                key={name}
                className={
                  btn +
                  (question === text
                    ? " bg-violet-400/15 text-violet-100 border-violet-400"
                    : "")
                }
                onClick={() => setQuestion(text)}
              >
                {name}
              </button>
            ))}
          </div>
          <label className="block">
            {history.length ? "Ask a follow-up" : "Your question"}
            <textarea
              className={input}
              rows={4}
              maxLength={1800}
              disabled={busy}
              placeholder="What if we change one of the Matches?"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
            />
          </label>
          {prompt !== question.trim() && (
            <p className="text-amber-200">
              Remove any API keys from your question.
            </p>
          )}
          <p className={hint}>
            {loading ? "Waiting for the price scan to finish…" : context.source}{" "}
            · Sends the site briefing, current result, three-Matches comparison,
            question and up to three previous exchanges. Keep private data out
            of chat.
          </p>
          <details>
            <summary className="text-xs text-violet-200 cursor-pointer">
              Preview what the AI receives
            </summary>
            <p className="text-xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere] max-h-64 overflow-auto mt-2">
              {preview}
            </p>
          </details>
          {busy ? (
            <button
              className={btn + " w-full"}
              onClick={() => {
                cancel();
                setProblem(
                  "Stopped waiting. Your provider may still bill the request.",
                );
              }}
            >
              Stop waiting
            </button>
          ) : (
            <button
              className="w-full rounded-lg bg-violet-300 text-slate-950 font-semibold py-3 disabled:opacity-40"
              disabled={blocked || !url || !model.trim() || !key.trim()}
              onClick={send}
            >
              Ask Brain
            </button>
          )}
          <p className={hint}>
            One request per tap. Provider credits may apply. No trades. Copy
            ideas you like before leaving this view or changing providers.
          </p>
          {problem && (
            <p role="alert" className="text-amber-200 text-sm">
              {problem}
            </p>
          )}
        </div>
        <details open={problem.includes("Copy briefing") || undefined}>
          <summary className="cursor-pointer text-violet-200">
            Use another chat without a key
          </summary>
          <div className="space-y-2 mt-3">
            <Copy
              label="Copy briefing"
              disabled={blocked}
              value={preview}
              onCopy={() => setCopied({ book, context, question: prompt })}
              done="Paste this into any AI chat, then paste its answer below."
            />
            <label className="block">
              Paste the AI reply
              <textarea
                rows={3}
                className={input}
                value={paste}
                maxLength={24000}
                onChange={(e) => setPaste(e.target.value)}
              />
            </label>
            <button
              className={btn + " w-full"}
              disabled={!copied || !paste.trim() || busy}
              onClick={() =>
                copied && add(redact(paste.trim(), key.trim()), copied)
              }
            >
              Check pasted reply
            </button>
          </div>
        </details>
      </div>
    </details>
  );
}
