import { describe, expect, it } from "vitest";
import { runConfig } from "./run.js";

const agent = { systemPrompt: "  Be brief.  ", model: "m-1", tools: ["bash", "read_file"], maxSteps: 5, allowOut: ["pypi.org"] };

describe("runConfig", () => {
  it("without an agent: every tool, default steps, env allowlist (no override)", () => {
    const c = runConfig(null, { APPROVAL_TIMEOUT_MINUTES: "2", BLOCKED_TOOLS: "git_push" });
    expect(c.tools).toEqual(["bash", "read_file", "write_file", "git_commit", "git_push", "list_secrets", "bash_with_secrets", "get_tool_details", "memory_search", "scratchpad", "read_skill", "spawn_helper", "send_to_user", "delegate_parallel"]);
    expect(c.policy.risks.get_tool_details).toBe("safe");
    expect(c.policy.blocked).toEqual(["git_push"]);
    expect(c.maxSteps).toBe(30);
    expect(c.approvalTimeoutMs).toBe(120_000);
    expect(c).not.toHaveProperty("allowOut");
    expect(c).not.toHaveProperty("model");
  });

  it("with an agent: its tools only (others blocked), model, trimmed instructions, steps, allowlist", () => {
    const c = runConfig(agent, {});
    expect(c.tools.slice(0, 3)).toEqual(["bash", "read_file", "get_tool_details"]);
    expect(c.policy.blocked.sort()).toEqual(["bash_with_secrets", "git_commit", "git_push", "list_secrets", "write_file"]);
    expect(c).toMatchObject({ model: "m-1", instructions: "Be brief.", maxSteps: 5, allowOut: ["pypi.org"] });
  });

  it("an agent with no tools listed gets them all; an empty allowlist means no network", () => {
    const c = runConfig({ ...agent, tools: [], allowOut: [], model: null, systemPrompt: "" }, {});
    expect(c.tools).toHaveLength(14);
    expect(c.allowOut).toEqual([]);
    expect(c).not.toHaveProperty("instructions");
  });

  it("reviewer on by default (REVIEWER=off turns it off); idle pause and thread TTL from env", () => {
    const c = runConfig(null, {});
    expect(c.policy.review).toBe(true);
    expect(c.idlePauseMs).toBe(10 * 60_000);
    expect(c.threadTtlMs).toBe(24 * 3_600_000);
    const d = runConfig(null, { REVIEWER: "off", SANDBOX_IDLE_MINUTES: "0.5", THREAD_TTL_HOURS: "1" });
    expect(d.policy.review).toBe(false);
    expect(d.idlePauseMs).toBe(30_000);
    expect(d.threadTtlMs).toBe(3_600_000);
  });

  it("rejects a bad approval timeout", () => {
    expect(() => runConfig(null, { APPROVAL_TIMEOUT_MINUTES: "0" })).toThrow(/positive/);
  });
});

describe("runConfig: parallel helpers (delegate_parallel)", () => {
  it("defaults to 3 at a time, takes PARALLEL_HELPERS, never more than 6, refuses nonsense", () => {
    expect(runConfig(null, {}).parallelHelpers).toBe(3);
    expect(runConfig(null, { PARALLEL_HELPERS: "2" }).parallelHelpers).toBe(2);
    expect(runConfig(null, { PARALLEL_HELPERS: "50" }).parallelHelpers).toBe(6);
    expect(() => runConfig(null, { PARALLEL_HELPERS: "0" })).toThrow(/PARALLEL_HELPERS/);
  });
});
