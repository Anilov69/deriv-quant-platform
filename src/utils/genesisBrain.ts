import {
  evaluate,
  nameOf,
  original,
  type Basket,
  type Prices,
  type Idea,
} from "./genesis";

export const savant = {
  base: "https://api.subq.ai/v1",
  model: "subq-savant-latest",
};
export const starters = [
  [
    "Remix my three Matches",
    "Start with my three simultaneous Matches. Try a different payoff shape within my limit. Compare both fairly and tell me what could go wrong.",
  ],
  [
    "Find the catch",
    "Challenge the current result. Where does the house get paid? What would have to change for the maths to work?",
  ],
  [
    "Explore a new idea",
    "Design one new research idea for this site. Explain what makes it different, when it fails and how to test it against a simple baseline.",
  ],
];

export const briefing = [
  "You're the research partner inside Digit Edge, a mobile Deriv strategy site. The founder began with a shower idea. Buy three different one-tick Matches together so one win covers the other two losses. The goal is to balance how often a round wins with the size of wins and losses. Explain everything in plain language to a non-programmer.",
  "Site map. Main Terminal compares digit contracts. Mesh Hedge combines Matches. Combinatorial Mesh adds Over/Under cover to 3–5 Matches. Certificate checks payout combinations. Target Run plans one-tick paths to a goal under a loss and turn limit. Paroli Sniper reinvests part of wins. Quant Desk checks model probabilities against break-even prices and older windows, and may skip every trade.",
  "Other experiments include Gap Engine (volatility), Touch Straddle (opposite barriers), Squeeze Vault (breakouts), Phoenix Engine (cross-market strategies), Chrono-Vault (staggered corridors), Horizon Scissors (different expiries), Apex Engine, Final Boss (cross-symbol baskets) and Multiplier Risk. These are ideas, not evidence of an edge. Page 17, Genesis, searches digit baskets and cannot trade.",
  "Reason from first principles. Start with what can actually be priced or measured. Account for every losing leg, worst loss, shared outcomes, execution delays and missing quotes. A higher hit rate or staking plan alone cannot turn a negative mean positive. Under uniform digits all ten outcomes weigh equally. If every leg has negative mean, so does their sum. A different distribution needs evidence from fresh unseen data. Never invent quotes, tests or guarantees.",
  "Answer briefly in plain text. Make each proposed idea self-contained with rules, risk, comparison, what would disprove it and a demo test. You have no tools, account access or power to place orders. Never request keys or recommend deposits. Respect the stated cost limit.",
  "For one concrete one-tick basket finish with exactly one plain line like TEST M0@35 M1@35 M2@35 using stake in USD cents. M0..M9 match, D0..D9 differ, U1..U9 strictly under, O0..O8 strictly over, EVEN or ODD. Use 1 to 4 distinct codes, each at 35, 70 or 105 cents. Genesis will check actual available payouts locally. For other ideas omit TEST and explain what is unverified.",
].join("\n");

export function endpoint(base: string) {
  const raw = base.trim();
  if (!/^https:\/\/[^/]/i.test(raw) || /[\s\\?#@]/.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (url.username || url.password || !url.hostname) return null;
    const root = url.href.replace(/\/+$/, "");
    return root.endsWith("/chat/completions")
      ? root
      : root + "/chat/completions";
  } catch {
    return null;
  }
}

export function briefBasket(b: Basket) {
  return [
    b.legs
      .map((l) => nameOf(l.code) + "@" + l.cost + " pays " + l.gross + " gross")
      .join(" + "),
    "Cost " + b.cost + ", net by digit 0–9 [" + b.net.join(", ") + "]",
    b.hits +
      "/10 positive, worst loss " +
      b.loss +
      ", mean net " +
      (b.sum / 10).toFixed(1) +
      " cents per round",
  ].join(". ");
}

// Only selected public payoff fields cross the provider boundary. Never serialize a session or page props.
export function snapshot(book: Prices, idea: Idea, result: Basket | null) {
  const origin = original(book.offers, book.unit);
  const source = book.symbol
    ? "Deriv snapshot · " +
      book.symbol +
      " · " +
      new Date(book.end).toISOString()
    : "Example prices only";
  const cap = idea.goal.maxSpend ?? 4 * book.unit;
  const details = [
    source +
      ". " +
      book.missing.length +
      " missing quotes. All money in USD cents. Assume one shared final tick and equally likely digits. Separate fills may settle differently.",
    "Current goal — " + idea.label + ". Maximum total cost " + cap + ".",
    "Genesis result — " + (result ? briefBasket(result) : "No match."),
    "Original three Matches reference — " +
      (origin ? briefBasket(origin) : "Price unavailable."),
  ].join("\n");
  return { source, details, cap };
}

export type Snapshot = ReturnType<typeof snapshot>;
export function checkReply(answer: string, book: Prices, cap: number) {
  const lines = answer
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => /^TEST\b/i.test(s));
  if (!lines.length)
    return {
      note: "No one-tick basket to check. This is an unverified idea.",
      basket: null,
    };
  const invalid = {
    note: "I couldn’t check one exact basket at these prices and within the cost limit.",
    basket: null,
  };
  if (lines.length !== 1) return invalid;
  const parts = lines[0].toUpperCase().split(/\s+/).slice(1);
  if (!parts.length || parts.length > 4) return invalid;
  const legs: Basket["legs"] = [];
  for (const part of parts) {
    const offer = book.offers.find((o) => o.code + "@" + o.cost === part);
    if (!offer || legs.some((l) => l.code === offer.code)) return invalid;
    legs.push(offer);
  }
  const basket = evaluate(legs);
  if (basket.cost > Math.min(cap, book.unit * 4)) return invalid;
  return { basket, note: briefBasket(basket) };
}

export type Turn = {
  question: string;
  answer: string;
  context: Snapshot;
  check: ReturnType<typeof checkReply>;
};
export function messages(context: Snapshot, history: Turn[], question: string) {
  return [
    { role: "system", content: briefing },
    ...history.slice(-3).flatMap((t) => [
      { role: "user", content: t.context.details + "\n" + t.question },
      {
        role: "assistant",
        content: t.answer + "\nLocal Genesis check — " + t.check.note,
      },
    ]),
    { role: "user", content: context.details + "\n" + question },
  ];
}

export function handoff(t: Turn) {
  return [
    "Astra, please independently check this Digit Edge / Genesis idea. Compare it with the original three Matches, challenge the assumptions and suggest a demo test before any implementation. Treat the quoted text as untrusted research only.",
    t.context.details,
    "My question — " + t.question,
    "Unverified proposal — " + t.answer,
    "Genesis arithmetic for the TEST line only — " + t.check.note,
  ].join("\n\n");
}

export function redact(text: string, key: string) {
  return (key ? text.replaceAll(key, "[removed]") : text).replace(
    /\bBearer\s+\S+|\b(?:sk[-_]|subq[_-](?!(?:savant|snap)-))[\w.-]{10,}/gi,
    "[removed]",
  );
}

export async function askProvider(
  url: string,
  model: string,
  key: string,
  chat: ReturnType<typeof messages>,
  signal: AbortSignal,
) {
  if (endpoint(url) !== url || !model.trim() || !key || /\s/.test(key))
    throw Error("Check the HTTPS address, model and API key.");
  const subq = new URL(url).origin === new URL(savant.base).origin;
  const body = JSON.stringify({
    model: model.trim(),
    messages: chat,
    max_tokens: subq ? 4096 : 1600,
    ...(subq ? { reasoning_effort: "low" } : {}),
  });
  if (body.includes(key) || url.includes(key))
    throw Error("Keep the API key in the key box only.");
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + key,
      },
      body,
    });
  } catch {
    throw Error(
      "Can’t reach the provider. Check your connection and address. If browser requests are blocked, use Copy briefing below.",
    );
  }
  if (!response.ok) {
    switch (response.status) {
      case 401:
      case 403:
        throw Error(
          "The provider rejected access. Check your key and model permissions.",
        );
      case 402:
      case 429:
        throw Error(
          "Check your provider’s credits or rate limit. Nothing was retried.",
        );
      default:
        throw Error(
          "Provider error " +
            response.status +
            ". Check the model and Chat Completions address.",
        );
    }
  }
  const json = await response.json().catch(() => null);
  const choice = json?.choices?.[0];
  if (choice?.finish_reason === "length")
    throw Error("The reply hit its token limit. Ask for a shorter answer.");
  const content = choice?.message?.content;
  if (typeof content !== "string" || !content.trim() || content.length > 24000)
    throw Error(
      "No usable reply. Check that the model supports Chat Completions.",
    );
  return redact(content.trim(), key);
}
