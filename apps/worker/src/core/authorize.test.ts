import { describe, expect, it } from "vitest";
import { authorize, notRunResult, type ToolPolicy } from "./authorize.js";

const policy: ToolPolicy = {
  risks: { read_file: "safe", bash: "review", write_file: "review", git_push: "irreversible" },
  blocked: [],
};
const call = (name: string, input: unknown = {}) => ({ id: "x", name, input });

describe("authorize", () => {
  it("allows safe and review tools, asks for irreversible ones", () => {
    expect(authorize(call("read_file"), policy)).toBe("allow");
    expect(authorize(call("bash", { command: "ls" }), policy)).toBe("allow");
    expect(authorize(call("git_push"), policy)).toBe("ask");
  });

  it("blocks tools on the block list, whatever their risk", () => {
    expect(authorize(call("read_file"), { ...policy, blocked: ["read_file"] })).toBe("block");
  });

  it("asks for `git push` run through bash", () => {
    expect(authorize(call("bash", { command: "git push origin main" }), policy)).toBe("ask");
    expect(authorize(call("bash", { command: "cd app && git -C . push" }), policy)).toBe("ask");
    expect(authorize(call("bash", { command: "git status; echo push" }), policy)).toBe("allow");
  });

  it("sends review-risk tools to the reviewer when review is on; never safe or blocked ones", () => {
    const on = { ...policy, review: true };
    expect(authorize(call("bash", { command: "ls" }), on)).toBe("review");
    expect(authorize(call("write_file"), on)).toBe("review");
    expect(authorize(call("read_file"), on)).toBe("allow");
    expect(authorize(call("git_push"), on)).toBe("ask");
    expect(authorize(call("bash", { command: "git push" }), on)).toBe("ask");
    expect(authorize(call("bash"), { ...on, blocked: ["bash"] })).toBe("block");
    expect(notRunResult("bash", "reviewer", "deletes the repo")).toMatch(/safety reviewer blocked it \(deletes the repo\)/);
  });

  it("lets unknown tools through to runTool, which reports them", () => {
    expect(authorize(call("nope"), policy)).toBe("allow");
  });

  it("explains a skipped call without inviting a retry", () => {
    expect(notRunResult("git_push", "rejected")).toMatch(/rejected.*Do not retry/s);
  });
});
