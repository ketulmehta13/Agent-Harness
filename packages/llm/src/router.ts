import { LLMStopError } from "./provider.js";
import type { ChatRequest, ChatResponse, LLMProvider, ModelSwitch } from "./provider.js";

/** One provider the router can use. The first route is the primary; the rest are fallbacks, in order. */
export type Route = {
  /** Short name for logs and events, e.g. "groq", "ollama". */
  name: string;
  provider: LLMProvider;
  /**
   * Model for this route. Absent = use the request's model (the primary keeps per-agent model choice).
   * Fallbacks need their own: a Groq model name means nothing to Ollama.
   */
  model?: string;
  /** Model for `tier: "cheap"` requests (simple steps such as summaries). Absent = the normal model. */
  cheapModel?: string;
  /** Prefix for the reported model name, e.g. "ollama/" so pricing and the UI can tell local models apart. */
  modelPrefix?: string;
};

export type RouterOptions = {
  routes: Route[];
  /** Per-attempt timeout. A hung provider counts as down. Default 120 s. */
  timeoutMs?: number;
  /** After a route fails, skip it for this long so every step doesn't wait on it again. Default 60 s. */
  cooldownMs?: number;
  /** Injectable for tests. */
  now?: () => number;
  log?: (msg: string) => void;
};

/**
 * LLMProvider that tries providers in order: Groq first, a local Ollama when Groq is rate-limited,
 * down or slow. Only "the provider is unavailable" errors fall through; a refusal or a bad request
 * would fail the same way on the fallback, so those are thrown as they are.
 */
export class RouterProvider implements LLMProvider {
  private readonly downUntil = new Map<string, number>();
  private readonly now: () => number;
  private readonly log: (msg: string) => void;

  constructor(private readonly opts: RouterOptions) {
    if (opts.routes.length === 0) throw new Error("RouterProvider needs at least one route");
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((m) => console.warn(`[llm-router] ${m}`));
  }

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const switches: ModelSwitch[] = [];
    const { routes } = this.opts;
    let lastErr: unknown;

    for (let i = 0; i < routes.length; i++) {
      const route = routes[i]!;
      const next = routes[i + 1];
      const model = modelFor(route, req);

      // A route that just failed is skipped while cooling down, unless it is the last resort.
      const until = this.downUntil.get(route.name) ?? 0;
      if (next && until > this.now()) {
        this.record(switches, route, model, next, modelFor(next, req), "cooldown");
        continue;
      }

      try {
        const res = await withTimeout(route.provider.chat({ ...req, model }), this.opts.timeoutMs ?? 120_000);
        this.downUntil.delete(route.name);
        const reported = route.modelPrefix ? `${route.modelPrefix}${res.model}` : res.model;
        return { ...res, model: reported, ...(switches.length ? { switches } : {}) };
      } catch (err) {
        lastErr = err;
        const reason = fallbackReason(err);
        if (!reason || !next) throw err;
        this.downUntil.set(route.name, this.now() + (this.opts.cooldownMs ?? 60_000));
        this.record(switches, route, model, next, modelFor(next, req), reason);
      }
    }
    throw lastErr;
  }

  private record(switches: ModelSwitch[], from: Route, fromModel: string, to: Route, toModel: string, reason: string) {
    const s: ModelSwitch = { from: `${from.name}/${fromModel}`, to: `${to.name}/${toModel}`, reason };
    switches.push(s);
    this.log(`switch ${s.from} -> ${s.to} (${reason})`);
  }
}

function modelFor(route: Route, req: ChatRequest): string {
  if (req.tier === "cheap" && route.cheapModel) return route.cheapModel;
  return route.model ?? req.model;
}

/** Why this error should move to the next provider, or null if it shouldn't. */
export function fallbackReason(err: unknown): string | null {
  if (err instanceof LLMStopError) return null; // refusal / max_tokens: same request fails anywhere
  if (err instanceof TimeoutError) return "timeout";
  const message = err instanceof Error ? err.message : String(err);
  const status = (err as { status?: number }).status ?? Number(/LLM API (\d{3})/.exec(message)?.[1]);
  if (status === 429) return "rate_limited";
  if (status === 408 || status >= 500) return `http_${status}`;
  if (status >= 400) return null; // bad request, bad key, too large: not a provider outage
  // No status at all: fetch failed (DNS, refused connection, reset).
  return "unreachable";
}

class TimeoutError extends Error {}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(`LLM call timed out after ${ms} ms`)), ms);
  });
  // The losing call keeps running in the background; its result is ignored.
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}
