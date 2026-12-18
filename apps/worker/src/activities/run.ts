import { ApplicationFailure, log } from "@temporalio/activity";
import { listServerTools, mcpToolName } from "@harness/mcp";
import { budgetMessage, budgetStatus, ensurePersonalWorkspace, Prisma, prisma, recordAudit, roleIn } from "@harness/db";
import type { Usage } from "@harness/llm";
import { matchSkills, TemplateAgentSchema, type Msg, type RunRequest } from "@harness/shared";
import type { ToolPolicy } from "../core/authorize.js";
import { historyFromSteps } from "../core/fork.js";
import type { SkillInfo } from "../core/memory.js";
import { listSkills } from "../memory/store.js";
import type { McpToolDef } from "../tools/mcp-types.js";
import { allTools, defaultTools, HARNESS_TOOLS } from "../tools/registry.js";
import type { Risk } from "../tools/types.js";
import { forgetSandbox, llmSetup, sandboxFor } from "./context.js";

/**
 * Settings the workflow needs but can't read itself (no env or DB access in workflow code).
 * Returned by an activity, so the values are recorded in history and a replay sees the same ones.
 */
export type RunConfig = {
  approvalTimeoutMs: number;
  policy: ToolPolicy;
  maxSteps: number;
  /** Tool names offered to the model. */
  tools: string[];
  /** Model override; absent = the provider's default. */
  model?: string;
  /** The agent's own instructions, appended to the harness system prompt. */
  instructions?: string;
  /** Sandbox egress allowlist; absent = SANDBOX_ALLOW_OUT. */
  allowOut?: string[];
  /** Prompt size (tokens) that triggers compaction + continueAsNew; absent = never compact. */
  compactAtTokens?: number;
  /** Skill names + descriptions for the system prompt. */
  skills?: SkillInfo[];
  /** Skills that match the task (feature 21): named in the first message so the agent reads them first. */
  suggestedSkills?: SkillInfo[];
  /** delegate_parallel: how many helpers run at the same time (PARALLEL_HELPERS, 1-6, default 3). */
  parallelHelpers?: number;
  /** Threads: pause the sandbox after this long without a message (SANDBOX_IDLE_MINUTES). */
  idlePauseMs: number;
  /** Threads: end the run after this long without a message (THREAD_TTL_HOURS). */
  threadTtlMs: number;
  /** Git author set in the sandbox (user.name / user.email); from the agent's config, never an AI name. */
  git?: GitIdentity;
  /** Tools from the user's MCP connectors (names are also in `tools`, risks in `policy`). */
  mcpTools?: McpToolDef[];
  /** Desktop sandbox with a live view. */
  desktop?: boolean;
  /** Snapshot the sandbox before risky tool calls, so a fork can restore files (CHECKPOINTS=off disables). */
  checkpoints?: boolean;
  /** A fork: the copied history to continue from, the counters to resume at, and the snapshot to start from. */
  fork?: ForkStart;
};

export type ForkStart = {
  fromRunId: string;
  /** Agent steps copied; the fork continues at step + 1. */
  step: number;
  /** First Step-row index the fork writes (rows before it were copied). */
  index: number;
  history: Msg[];
  /** Checkpoint taken at or before the fork point; absent = start from a fresh sandbox. */
  snapshot?: string;
};

export type GitIdentity = { name: string; email: string };

/** The agent fields startRun applies (a subset of the Agent row, so tests can pass plain objects). */
export type AgentSettings = {
  name?: string;
  systemPrompt: string;
  model: string | null;
  tools: string[];
  maxSteps: number;
  allowOut: string[];
  gitName?: string | null;
  gitEmail?: string | null;
};

/** The agent's configured git author; unset fields fall back to the agent's name and the owner's email. */
export function gitIdentity(agent: AgentSettings | null, ownerEmail: string | undefined): GitIdentity {
  return {
    name: agent?.gitName?.trim() || agent?.name?.trim() || ownerEmail?.split("@")[0] || "agent",
    email: agent?.gitEmail?.trim() || ownerEmail || "agent@localhost",
  };
}

const DEFAULT_APPROVAL_TIMEOUT_MINUTES = 15;
const DEFAULT_MAX_STEPS = 30;
const DEFAULT_IDLE_MINUTES = 10;
const DEFAULT_THREAD_TTL_HOURS = 24;

export type StartRunInput = {
  runId: string;
  workflowId: string;
  req: RunRequest;
  /** Set for helper runs (spawn_helper). */
  parentRunId?: string;
};

/**
 * Creates (or, on retry/duplicate, finds) the Run row. Keyed on idempotencyKey, so it's safe to run twice.
 * Returns the run's config: env settings plus the run's agent, if it has one.
 */
/**
 * Where a run lives (feature 16): a helper in its parent's workspace; otherwise the request's (checked
 * again here: the starter must still be a member who may start runs), else the user's personal one.
 * Script runs whose user has no account row get none.
 */
async function runWorkspace(input: StartRunInput): Promise<string | null> {
  const { req } = input;
  if (input.parentRunId) {
    return (await prisma.run.findUnique({ where: { id: input.parentRunId }, select: { workspaceId: true } }))?.workspaceId ?? null;
  }
  if (req.workspaceId) {
    const role = await roleIn(prisma, req.userId, req.workspaceId);
    if (role !== "member" && role !== "approver" && role !== "owner") {
      throw ApplicationFailure.nonRetryable("not allowed to start runs in this workspace", "WorkspaceForbidden");
    }
    return req.workspaceId;
  }
  if (!(await prisma.user.findUnique({ where: { id: req.userId }, select: { id: true } }))) return null;
  return ensurePersonalWorkspace(prisma, req.userId);
}

export async function startRun(input: StartRunInput): Promise<RunConfig> {
  const { runId, workflowId, req } = input;
  const workspaceId = await runWorkspace(input);
  let agent: AgentSettings | null = null;
  if (req.agentId) {
    // Scoped to the run's workspace (or, for older rows, its user): a request can't borrow another team's agent.
    agent = await prisma.agent.findFirst({ where: { id: req.agentId, OR: [...(workspaceId ? [{ workspaceId }] : []), { userId: req.userId, workspaceId: null }] } });
    if (!agent) throw ApplicationFailure.nonRetryable(`agent ${req.agentId} not found`, "AgentNotFound");
  } else if (req.templateId) {
    // A template run without a picked agent uses the template's own settings (tools, limits, allowlist).
    const t = await prisma.template.findUnique({ where: { id: req.templateId }, select: { title: true, agent: true } });
    if (!t) throw ApplicationFailure.nonRetryable(`template ${req.templateId} not found`, "TemplateNotFound");
    agent = { name: t.title, ...TemplateAgentSchema.parse(t.agent) };
  }
  // Fork / replay: only from the user's own run. Read before the row exists, so a bad id fails cleanly.
  let fork: ForkStart | undefined;
  if (req.fork) {
    const src = await prisma.run.findFirst({ where: { id: req.fork.runId, OR: [...(workspaceId ? [{ workspaceId }] : []), { userId: req.userId }] }, select: { id: true } });
    if (!src) throw ApplicationFailure.nonRetryable(`run ${req.fork.runId} not found`, "ForkSourceNotFound");
    if (req.fork.beforeIndex !== undefined) fork = await forkStart(src.id, req.fork.beforeIndex);
  }
  await prisma.run.upsert({
    where: { idempotencyKey: req.idempotencyKey },
    create: {
      id: runId,
      workflowId,
      userId: req.userId,
      ...(workspaceId ? { workspaceId } : {}),
      source: req.source,
      task: req.task,
      idempotencyKey: req.idempotencyKey,
      status: "RUNNING",
      ...(req.threadId ? { threadId: req.threadId } : {}),
      ...(req.agentId ? { agentId: req.agentId } : {}),
      ...(req.templateId ? { templateId: req.templateId } : {}),
      ...(input.parentRunId ? { parentRunId: input.parentRunId } : {}),
      ...(req.desktop && !input.parentRunId ? { desktop: true } : {}),
      ...(req.fork ? { forkOfRunId: req.fork.runId } : {}),
      ...(fork ? { forkAtStep: fork.step + 1 } : {}),
    },
    update: { status: "RUNNING" },
  });
  // Audit (feature 18), once per run however often this activity retries. A person started it when it came
  // from the dashboard or API; cron, webhooks and helper runs are the harness acting for the owner.
  const byPerson = (req.source === "api" || req.source === "chat") && !input.parentRunId;
  await recordAudit(prisma, {
    action: "run.start",
    workspaceId,
    actorId: byPerson ? req.userId : null,
    runId,
    targetType: "run",
    targetId: runId,
    dedupeKey: `run.start:${runId}`,
    meta: {
      source: req.source,
      owner: req.userId,
      task: req.task.slice(0, 200),
      ...(req.agentId ? { agentId: req.agentId } : {}),
      ...(req.templateId ? { templateId: req.templateId } : {}),
      ...(req.fork ? { forkOf: req.fork.runId } : {}),
      ...(input.parentRunId ? { parentRunId: input.parentRunId } : {}),
    },
  });
  if (fork) await copySteps(fork.fromRunId, runId, fork.index);
  if (req.fileIds?.length) {
    // Only the user's own uploads that aren't on another run; a retry finds them already attached here.
    await prisma.artifact.updateMany({
      where: { id: { in: req.fileIds }, userId: req.userId, kind: "input", OR: [{ runId: null }, { runId }] },
      data: { runId },
    });
  }
  // Budget gate for every new run, whatever started it (API, cron, webhook). The row exists first, so the
  // refusal shows up in /runs as a FAILED run with the reason. Helpers spend from their parent's run,
  // which already passed this gate.
  if (!input.parentRunId) {
    const budget = await budgetStatus(prisma, req.userId);
    if (budget.exceeded) throw ApplicationFailure.nonRetryable(budgetMessage(budget), "BudgetExceeded");
  }
  const owner = await prisma.user.findUnique({ where: { id: req.userId }, select: { email: true } });
  const base = runConfig(agent);
  const mcpTools = await connectorTools(req.userId, req.agentId);
  return {
    ...base,
    ...(mcpTools.length
      ? {
          mcpTools,
          tools: [...base.tools, ...mcpTools.map((t) => t.name)],
          policy: { ...base.policy, risks: { ...base.policy.risks, ...Object.fromEntries(mcpTools.map((t) => [t.name, t.risk])) } },
        }
      : {}),
    ...(req.desktop ? { desktop: true } : {}),
    ...(process.env.CHECKPOINTS !== "off" && !input.parentRunId ? { checkpoints: true } : {}),
    ...(fork ? { fork } : {}),
    compactAtTokens: llmSetup().compactAtTokens,
    ...(await skillsFor(req.userId, req.task)),
    git: gitIdentity(agent, owner?.email),
  };
}

/** Every skill for the system prompt, plus the few that match this task. Computed here, not in the workflow: it reads the DB. */
async function skillsFor(userId: string, task: string): Promise<{ skills: SkillInfo[]; suggestedSkills?: SkillInfo[] }> {
  const skills = await listSkills(userId);
  const suggested = matchSkills(task, skills);
  return { skills, ...(suggested.length ? { suggestedSkills: suggested } : {}) };
}

/** The source run's steps before the fork point, as history, plus the latest checkpoint at or before it. */
export async function forkStart(fromRunId: string, beforeIndex: number): Promise<ForkStart> {
  const steps = await prisma.step.findMany({
    where: { runId: fromRunId, index: { lt: beforeIndex } },
    orderBy: { index: "asc" },
    select: { index: true, kind: true, name: true, input: true, output: true },
  });
  const { history, step } = historyFromSteps(steps.map((s) => ({ ...s, kind: s.kind === "tool" ? "tool" : "llm" })));
  const cp = await prisma.checkpoint.findFirst({
    where: { runId: fromRunId, stepIndex: { lte: beforeIndex } },
    orderBy: { stepIndex: "desc" },
  });
  return { fromRunId, step, index: beforeIndex, history, ...(cp ? { snapshot: cp.snapshotId } : {}) };
}

/**
 * Copies the source's Step rows before the fork point, so the fork's log shows them. Cost 0: they were
 * paid for once, by the source run. skipDuplicates makes a retried startRun harmless.
 */
async function copySteps(fromRunId: string, toRunId: string, beforeIndex: number): Promise<void> {
  const rows = await prisma.step.findMany({ where: { runId: fromRunId, index: { lt: beforeIndex } }, orderBy: { index: "asc" } });
  if (!rows.length) return;
  await prisma.step.createMany({
    skipDuplicates: true,
    data: rows.map((r) => ({
      runId: toRunId,
      index: r.index,
      kind: r.kind,
      name: r.name,
      input: r.input === null ? Prisma.DbNull : (r.input as Prisma.InputJsonValue),
      output: r.output === null ? Prisma.DbNull : (r.output as Prisma.InputJsonValue),
      durationMs: r.durationMs,
      costUsd: 0,
    })),
  });
}

const RISKS: Risk[] = ["safe", "review", "irreversible"];

/**
 * The user's enabled connectors (all-runs ones plus this agent's), each asked for its tools; only the
 * allowed ones are kept. A server that's down or refuses is skipped with a warning: the run still
 * starts, just without that connector's tools.
 */
export async function connectorTools(userId: string, agentId: string | undefined, env: NodeJS.ProcessEnv = process.env): Promise<McpToolDef[]> {
  const rows = await prisma.connector.findMany({
    where: { userId, enabled: true, OR: [{ agentId: null }, ...(agentId ? [{ agentId }] : [])] },
    orderBy: { name: "asc" },
  });
  const lists = await Promise.all(
    rows
      .filter((c) => c.allowedTools.length > 0)
      .map(async (c) => {
        const target = { id: c.id, name: c.name, url: c.url, authEnv: c.authEnv };
        try {
          const offered = await listServerTools(target, env);
          const risk = RISKS.includes(c.risk as Risk) ? (c.risk as Risk) : "review";
          return offered
            .filter((t) => c.allowedTools.includes(t.name))
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((t): McpToolDef => ({
              name: mcpToolName(c.name, t.name),
              remoteName: t.name,
              description: t.description.slice(0, 3_000),
              inputSchema: t.inputSchema,
              risk,
              connector: target,
            }));
        } catch (err) {
          const error = err instanceof Error ? err.message : String(err);
          try {
            log.warn("connector skipped", { connector: c.name, error });
          } catch {
            console.warn(`[worker] connector ${c.name} skipped: ${error}`);
          }
          return [];
        }
      }),
  );
  return lists.flat();
}

export function runConfig(agent: AgentSettings | null, env: NodeJS.ProcessEnv = process.env): RunConfig {
  const positive = (name: string, fallback: number) => {
    const n = Number(env[name] || fallback);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive number`);
    return n;
  };
  const minutes = positive("APPROVAL_TIMEOUT_MINUTES", DEFAULT_APPROVAL_TIMEOUT_MINUTES);
  const all = defaultTools.map((t) => t.name);
  const chosen = agent?.tools.length ? all.filter((n) => agent.tools.includes(n)) : all;
  // Every run gets the harness tools: get_tool_details (the model sees tool names only and fetches
  // schemas on demand), memory, skills and spawn_helper.
  const tools = [...chosen, ...HARNESS_TOOLS];
  const envBlocked = (env.BLOCKED_TOOLS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return {
    approvalTimeoutMs: Math.round(minutes * 60_000),
    idlePauseMs: Math.round(positive("SANDBOX_IDLE_MINUTES", DEFAULT_IDLE_MINUTES) * 60_000),
    threadTtlMs: Math.round(positive("THREAD_TTL_HOURS", DEFAULT_THREAD_TTL_HOURS) * 3_600_000),
    policy: {
      risks: Object.fromEntries(allTools.map((t) => [t.name, t.risk])),
      // Tools the agent doesn't have are blocked too: the model isn't offered them, but it could still name one.
      blocked: [...new Set([...envBlocked, ...all.filter((n) => !tools.includes(n))])],
      // The reviewer model checks "review"-risk calls unless REVIEWER=off.
      review: env.REVIEWER !== "off",
    },
    maxSteps: agent?.maxSteps ?? DEFAULT_MAX_STEPS,
    tools,
    parallelHelpers: Math.min(6, Math.floor(positive("PARALLEL_HELPERS", 3))),
    ...(agent?.model ? { model: agent.model } : {}),
    ...(agent?.systemPrompt.trim() ? { instructions: agent.systemPrompt.trim() } : {}),
    ...(agent ? { allowOut: agent.allowOut } : {}),
  };
}

export type SaveStepInput = {
  runId: string;
  /** Global step-row index within the run; (runId, index) is unique. */
  index: number;
  kind: "llm" | "tool";
  name?: string;
  input?: unknown;
  output?: unknown;
  durationMs?: number;
  /** Model cost of this step (llm steps). */
  costUsd?: number;
  /** The run's cumulative cost so far; written to Run.costUsd (absolute, so a retry is harmless). */
  runCostUsd?: number;
};

/** Upsert on (runId, index): a retried activity rewrites the same row instead of adding one (rule 2). */
export async function saveStep(s: SaveStepInput): Promise<void> {
  const data = {
    kind: s.kind,
    name: s.name ?? null,
    input: json(s.input),
    output: json(s.output),
    durationMs: s.durationMs ?? null,
    costUsd: s.costUsd ?? 0,
  };
  await prisma.step.upsert({
    where: { runId_index: { runId: s.runId, index: s.index } },
    create: { runId: s.runId, index: s.index, ...data },
    update: data,
  });
  if (s.runCostUsd !== undefined) await prisma.run.update({ where: { id: s.runId }, data: { costUsd: s.runCostUsd } });
}

export type FinishRunInput = {
  runId: string;
  sandboxId?: string;
  status: "COMPLETED" | "FAILED" | "CANCELLED";
  finalText?: string;
  error?: string;
  usage: Usage;
  costUsd: number;
};

/** Status while a run lives on: a thread going IDLE after an answer, and back to RUNNING on a message. */
export async function setRunStatus(input: { runId: string; status: "RUNNING" | "IDLE" | "TAKEN_OVER"; finalText?: string }): Promise<void> {
  await prisma.run.update({
    where: { id: input.runId },
    data: { status: input.status, ...(input.finalText !== undefined ? { finalText: input.finalText } : {}) },
  });
}

/** Records the outcome and kills the sandbox. Idempotent: rewriting the same values and killing twice are harmless. */
export async function finishRun(f: FinishRunInput): Promise<void> {
  await prisma.run.update({
    where: { id: f.runId },
    data: {
      status: f.status,
      finalText: f.finalText ?? null,
      error: f.error ?? null,
      usage: f.usage,
      costUsd: f.costUsd,
      finishedAt: new Date(),
    },
  });
  if (f.sandboxId) {
    try {
      await (await sandboxFor(f.sandboxId)).kill();
    } catch {
      // Already gone (killed earlier, or timed out on E2B): nothing to clean up.
    } finally {
      forgetSandbox(f.sandboxId);
    }
  }
}

function json(v: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  // Prisma needs JsonNull (not undefined/null) to store "no value" in a Json column.
  return v === undefined || v === null ? Prisma.JsonNull : (v as Prisma.InputJsonValue);
}
