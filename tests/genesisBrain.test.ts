import { afterEach, describe, it, expect, vi } from "vitest";
import { example, original, preset } from "../src/utils/genesis";
import {
  askProvider,
  endpoint,
  messages,
  snapshot,
  checkReply,
  handoff,
  savant,
  redact,
} from "../src/utils/genesisBrain";

const book = example(35, true);
const first = original(book.offers, 35)!;
const ctx = snapshot(book, preset(0), first);
const answer = "Compare an even contract.\nTEST EVEN@35";
const turn = {
  context: ctx,
  question: "Remix this",
  answer,
  check: checkReply(answer, book, 105),
};
const url = endpoint(savant.base)!;
const key = "dummy-key-for-local-tests";
afterEach(() => vi.unstubAllGlobals());

describe("Genesis strategy research", () => {
  it("briefs a new model and includes only the recent three exchanges", () => {
    const chat = messages(
      ctx,
      [{ ...turn, question: "forgotten" }, turn, turn, turn],
      "why?",
    );
    expect(chat).toHaveLength(8);
    expect(chat[0].content).toContain("Paroli Sniper");
    expect(chat[0].content).toContain("three different one-tick Matches");
    expect(chat.at(-1)?.content).toContain("Example prices only");
    expect(chat[2].content).toContain("Local Genesis check");
    expect(JSON.stringify(chat)).not.toContain("forgotten");
  });
  it("uses only allowlisted facts from a quote snapshot", () => {
    const source = {
      ...book,
      symbol: "R_100",
      end: 1000,
      token: key,
      balance: 12345,
      accountId: "unwanted",
    };
    const text = handoff({
      ...turn,
      context: snapshot(source, preset(1), null),
    });
    expect(text).toContain("R_100");
    expect(text).toContain("1970-01-01T00:00:01");
    expect(text).toContain("No match");
    expect(text).toContain("net by digit");
    expect(text).toContain(answer);
    expect(text).not.toMatch(/dummy-key|unwanted|12345/);
  });
  it("uses exact quoted payouts regardless of model claims", () => {
    const r = checkReply("Guaranteed!\nTEST M0@35 M1@35 M2@35", book, 105);
    expect(r.basket).toEqual(first);
    expect(r.basket?.sum).toBeLessThan(0);
    expect(first.net).toEqual([
      207, 207, 207, -105, -105, -105, -105, -105, -105, -105,
    ]);
  });
  it.each([
    "strategy only",
    "TEST",
    "TEST O9@35",
    "TEST M1@35 M1@70",
    "TEST M1@35\nTEST M3@35",
    "TEST D2@105 M4@35",
    "TEST M1@36",
    "TEST ODD@35 <button>",
    "TEST D1@35 M3@35 M5@35 D0@35 D4@35",
  ])("leaves unsupported replies unverified (%s)", (s) => {
    expect(checkReply(s, book, 105).basket).toBeNull();
  });
  it("doesn't make up missing prices", () => {
    expect(checkReply(answer, { ...book, offers: [] }, 105).basket).toBeNull();
  });
});
describe("optional provider", () => {
  it("accepts base and full URLs and requires trusted transport", () => {
    expect(url).toBe("https://api.subq.ai/v1/chat/completions");
    expect(endpoint(url + "/")).toBe(url);
    expect(endpoint("https://custom.test/path/")).toBe(
      "https://custom.test/path/chat/completions",
    );
    for (const base of [
      "http://example.com",
      "javascript:foo",
      "https://user:pass@example.com",
      "https://example.com?key=123",
      "https://example.com/#token",
      "https://",
      "https://ex ample.com",
    ])
      expect(endpoint(base)).toBeNull();
  });
  const request = (address = url) =>
    askProvider(
      address,
      savant.model,
      key,
      messages(ctx, [], "hello"),
      new AbortController().signal,
    );
  it("sends one scoped authenticated request and ignores any tool instructions", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        Response.json({
          choices: [
            {
              message: {
                content: answer + " " + key,
                tool_calls: [{ name: "buy" }],
              },
            },
          ],
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    expect(await request()).toBe(answer + " [removed]");
    expect(fetchMock).toHaveBeenCalledOnce();
    const [address, options] = fetchMock.mock.calls[0];
    expect(address).toEqual(url);
    expect(options).toMatchObject({
      redirect: "error",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      headers: { Authorization: "Bearer " + key },
    });
    expect(options.body).not.toContain(key);
    expect(JSON.parse(options.body)).toMatchObject({
      model: savant.model,
      reasoning_effort: "low",
      max_tokens: 4096,
    });
  });
  it("doesn't include SubQ options on other providers", async () => {
    const mock = vi
      .fn()
      .mockResolvedValue(
        Response.json({ choices: [{ message: { content: "ok" } }] }),
      );
    vi.stubGlobal("fetch", mock);
    await request(endpoint("https://other.test/v1")!);
    expect(mock.mock.calls[0][1].body).not.toContain("reasoning_effort");
  });
  it("rejects invalid endpoints and secrets in the prompt before sending", async () => {
    const mock = vi.fn();
    vi.stubGlobal("fetch", mock);
    await expect(request("http://example.com")).rejects.toThrow();
    await expect(
      askProvider(
        url,
        savant.model,
        key,
        messages(ctx, [], key),
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    expect(mock).not.toHaveBeenCalled();
    expect(redact("Bearer ABCDEF " + key, key)).toEqual("[removed] [removed]");
    expect(redact(savant.model, key)).toBe(savant.model);
  });
  it("does not echo raw provider errors or retry failed calls", async () => {
    const mock = vi.fn().mockResolvedValue(new Response(key, { status: 429 }));
    vi.stubGlobal("fetch", mock);
    await expect(request()).rejects.toThrow("credits");
    expect(mock).toHaveBeenCalledOnce();
  });
  it("handles an empty model response or blocked browser connection", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({ choices: [] }))
        .mockRejectedValueOnce(new TypeError(key)),
    );
    await expect(request()).rejects.toThrow("No usable reply");
    await expect(request()).rejects.toThrow("Copy briefing");
  });
});
