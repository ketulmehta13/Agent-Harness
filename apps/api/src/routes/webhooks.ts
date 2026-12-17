import express, { Router } from "express";
import { runWorkflowId, type RunRequest } from "@harness/shared";
import type { AppDeps } from "../lib/deps.js";
import { issueTask, matchGithubSecret } from "../lib/github.js";
import { HttpError } from "../lib/http.js";

/** Mounted before express.json(): the signature is over the raw bytes, so this route parses them itself. */
export function webhookRoutes(deps: AppDeps): Router {
  const r = Router();

  r.post("/github", express.raw({ type: () => true, limit: "5mb" }), async (req, res) => {
    const secret = deps.config.githubWebhookSecret;
    if (!secret) throw new HttpError(503, "GitHub webhooks are not configured (GITHUB_WEBHOOK_SECRET)");
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const matched = matchGithubSecret({ current: secret, previous: deps.config.githubWebhookSecretPrevious }, raw, req.get("x-hub-signature-256"));
    if (!matched) throw new HttpError(401, "bad signature");
    const delivery = req.get("x-github-delivery");
    // Tells the operator GitHub still uses the old secret; when these stop, the rotation is done.
    if (matched === "previous") console.warn(`[webhook] delivery ${delivery ?? "?"} signed with GITHUB_WEBHOOK_SECRET_PREVIOUS`);
    const event = req.get("x-github-event");
    if (!delivery || !event) throw new HttpError(400, "missing X-GitHub-Delivery or X-GitHub-Event");

    // Reply first: GitHub gives up after 10 s and retries. The run starts after the response.
    res.status(200).json({ ok: true });
    const work = handleDelivery(deps, event, delivery, raw).catch((err) => console.error(`[webhook] delivery ${delivery} failed:`, err));
    deps.track?.(work);
  });

  return r;
}

async function handleDelivery(deps: AppDeps, event: string, delivery: string, raw: Buffer): Promise<void> {
  let payload: unknown;
  try {
    payload = JSON.parse(raw.toString("utf8"));
  } catch {
    console.warn(`[webhook] delivery ${delivery}: body is not JSON (set the webhook content type to application/json)`);
    return;
  }
  const action = (payload as { action?: unknown } | null)?.action;
  const label = typeof action === "string" ? `${event}.${action}` : event;
  const task = issueTask(event, payload);
  if (!task) {
    // ping, other events, other issue actions: acknowledged, nothing to do. Logged so a missing run is explainable.
    console.log(`[webhook] delivery ${delivery}: ${label} ignored (only issues.opened starts a run)`);
    return;
  }

  const agentId = deps.config.githubWebhookAgentId;
  const agent = agentId ? await deps.db.agent.findUnique({ where: { id: agentId } }) : null;
  if (!agent) {
    console.warn(`[webhook] delivery ${delivery}: GITHUB_WEBHOOK_AGENT_ID is unset or not an agent; no run started`);
    return;
  }

  // The delivery id is the idempotency key: GitHub redelivering it maps to the same run.
  const key = `github:${delivery}`;
  if (await deps.db.run.findUnique({ where: { idempotencyKey: key } })) {
    console.log(`[webhook] delivery ${delivery}: already handled`);
    return;
  }
  const req: RunRequest = { source: "webhook", userId: agent.userId, task, idempotencyKey: key, agentId: agent.id };
  const { runId } = await deps.control.start(req, { workflowId: runWorkflowId(key), thread: false });
  console.log(`[webhook] delivery ${delivery}: started run ${runId}`);
}
