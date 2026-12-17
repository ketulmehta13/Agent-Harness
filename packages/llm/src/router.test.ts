import { describe, expect, it } from "vitest";
import { providerFromEnv } from "./from-env.js";
import { OpenAICompatProvider } from "./openai-compat.js";
import { costUsd } from "./pricing.js";
import { LLMStopError } from "./provider.js";
import type { ChatRequest, ChatResponse, LLMProvider } from "./provider.js";
import { fallbackReason, RouterProvider } from "./router.js";

const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 };
const req: ChatRequest = { system: "s", messages: [{ role: "user", content: "hi" }], tools: [], model: "openai/gpt-oss-120b" };

/** Records the models it was asked for; answers or throws per call. */
function fake(behave: (model: string) => ChatResponse | Error | "hang") {
  const models: string[] = [];
  const provider: LLMProvider = {
    chat: async (r) => {
      models.push(r.model);
      const out = behave(r.model);
      if (out === "hang") return new Promise(() => {});
      if (out instanceof Error) throw out;
      return out;
    },
  };
  return { provider, models };
}
const ok = (text: string) => (model: string): ChatResponse => ({ type: "final", text, usage, model });
const httpErr = (status: number) => Object.assign(new Error(`LLM API ${status}: nope`), { status });

function router(primary: LLMProvider, fallback: LLMProvider, opts: { now?: () => number; timeoutMs?: number } = {}) {
  const logs: string[] = [];
  const r = new RouterProvider({
    routes: [
      { name: "groq", provider: primary, cheapModel: "openai/gpt-oss-20b" },
      { name: "ollama", provider: fallback, model: "qwen2.5:7b", modelPrefix: "ollama/" },
    ],
    log: (m) => logs.push(m),
    ...opts,
  });
  return { r, logs };
}

describe("RouterProvider", () => {
  it("uses the primary with the requested model while it works", async () => {
    const g = fake(ok("from groq"));
    const o = fake(ok("from ollama"));
    const res = await router(g.provider, o.provider).r.chat(req);
    expect(res).toMatchObject({ text: "from groq", model: "openai/gpt-oss-120b" });
    expect(res.switches).toBeUndefined();
    expect(o.models).toEqual([]);
  });

  it.each([
    ["429", httpErr(429), "rate_limited"],
    ["503", httpErr(503), "http_503"],
    ["network failure", new TypeError("fetch failed"), "unreachable"],
  ])("falls back to ollama on %s, reports the switch and logs it", async (_, err, reason) => {
    const g = fake(() => err);
    const o = fake(ok("from ollama"));
    const { r, logs } = router(g.provider, o.provider);
    const res = await r.chat(req);
    expect(res).toMatchObject({ text: "from ollama", model: "ollama/qwen2.5:7b" });
    expect(res.switches).toEqual([{ from: "groq/openai/gpt-oss-120b", to: "ollama/qwen2.5:7b", reason }]);
    expect(o.models).toEqual(["qwen2.5:7b"]);
    expect(logs).toEqual([`switch groq/openai/gpt-oss-120b -> ollama/qwen2.5:7b (${reason})`]);
  });

  it("treats a hung primary as down after the timeout", async () => {
    const g = fake(() => "hang");
    const o = fake(ok("from ollama"));
    const res = await router(g.provider, o.provider, { timeoutMs: 20 }).r.chat(req);
    expect(res.switches?.[0]?.reason).toBe("timeout");
  });

  it("does not fall back on a refusal or a bad request: those fail the same anywhere", async () => {
    for (const err of [new LLMStopError("refusal", "no"), httpErr(400), httpErr(401)]) {
      const o = fake(ok("x"));
      await expect(router(fake(() => err).provider, o.provider).r.chat(req)).rejects.toBe(err);
      expect(o.models).toEqual([]);
    }
  });

  it("throws the last error when every route fails", async () => {
    const last = httpErr(500);
    await expect(router(fake(() => httpErr(429)).provider, fake(() => last).provider).r.chat(req)).rejects.toBe(last);
  });

  it("skips the primary while it cools down, then tries it again", async () => {
    let t = 0;
    let groqUp = false;
    const g = fake((m) => (groqUp ? ok("groq")(m) : httpErr(429)));
    const o = fake(ok("ollama"));
    const { r } = router(g.provider, o.provider, { now: () => t });
    await r.chat(req); // 429 -> ollama, groq cools down for 60 s
    groqUp = true;
    t = 30_000;
    const during = await r.chat(req);
    expect(during.switches?.[0]?.reason).toBe("cooldown");
    expect(g.models).toHaveLength(1); // not called while cooling down
    t = 61_000;
    expect((await r.chat(req)).text).toBe("groq");
  });

  it("per-step model choice: a cheap step uses the cheap model on the primary", async () => {
    const g = fake(ok("groq"));
    const res = await router(g.provider, fake(ok("o")).provider).r.chat({ ...req, tier: "cheap" });
    expect(g.models).toEqual(["openai/gpt-oss-20b"]);
    expect(res.model).toBe("openai/gpt-oss-20b");
  });

  it("with Groq's real provider mocked to 429, the call finishes on the fallback", async () => {
    let groqCalls = 0;
    const groq = new OpenAICompatProvider({
      baseUrl: "https://groq.test",
      apiKey: "k",
      maxRetries: 1,
      sleep: async () => {},
      fetch: async () => {
        groqCalls++;
        return new Response(JSON.stringify({ error: { message: "rate limit reached for requests per day" } }), { status: 429 });
      },
    });
    const ollama = new OpenAICompatProvider({
      baseUrl: "http://ollama.test/v1",
      apiKey: "ollama",
      fetch: async (_url, init) => {
        const model = (JSON.parse(String(init?.body)) as { model: string }).model;
        return Response.json({ model, choices: [{ finish_reason: "stop", message: { content: "done locally" } }], usage: { prompt_tokens: 3, completion_tokens: 2 } });
      },
    });
    const res = await router(groq, ollama).r.chat(req);
    expect(groqCalls).toBe(2); // first try + one retry, then it gives up
    expect(res).toMatchObject({ type: "final", text: "done locally", model: "ollama/qwen2.5:7b" });
    expect(costUsd(res.model, res.usage)).toBe(0);
  });
});

describe("fallbackReason", () => {
  it("reads the status from the provider's error message", () => {
    expect(fallbackReason(new Error("LLM API 429: slow down"))).toBe("rate_limited");
    expect(fallbackReason(new Error("LLM API 413: too big"))).toBeNull();
  });
});

describe("providerFromEnv with LLM_FALLBACK", () => {
  it("wraps the primary in a router and names both in the label", () => {
    const s = providerFromEnv({ GROQ_API_KEY: "k", LLM_FALLBACK: "ollama", OLLAMA_MODEL: "llama3.1:8b" });
    expect(s.provider).toBeInstanceOf(RouterProvider);
    expect(s.label).toBe("groq · openai/gpt-oss-120b -> fallback ollama · llama3.1:8b");
  });

  it("is off by default and rejects unknown fallbacks", () => {
    expect(providerFromEnv({ GROQ_API_KEY: "k" }).provider).toBeInstanceOf(OpenAICompatProvider);
    expect(() => providerFromEnv({ GROQ_API_KEY: "k", LLM_FALLBACK: "gpt" })).toThrow(/Unknown LLM_FALLBACK/);
  });
});
