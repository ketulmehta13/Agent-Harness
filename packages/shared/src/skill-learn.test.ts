import { describe, expect, it } from "vitest";
import { SKILL_NAME } from "./memory.js";
import { draftSkill, matchSkills, skillNameFor, type StepLike } from "./skill-learn.js";

const tool = (name: string, input: Record<string, unknown>, output: string, isError = false): StepLike => ({
  kind: "tool",
  name,
  input: { id: "fc_1", input },
  output: { output, isError },
});
const bash = (command: string, exit = 0) => tool("bash", { command }, `<untrusted_content source="bash">\nexit code: ${exit}\nstdout:\nok\n</untrusted_content>`);

describe("draftSkill", () => {
  const steps: StepLike[] = [
    { kind: "llm", name: "model", input: null, output: { text: "thinking" } },
    tool("get_tool_details", { names: ["bash"] }, "[]"),
    bash("git clone https://github.com/x/y repo"),
    bash("cd repo && pytest -q", 1),
    bash("cd repo && pip install -r requirements.txt"),
    bash("cd repo && pip install -r requirements.txt"),
    tool("write_file", { path: "/workspace/repo/fix.py", content: "x" }, "written"),
    bash("cd repo && pytest -q"),
    tool("send_to_user", { text: "done" }, "Sent"),
  ];

  it("writes goal, the steps that worked in order, and the checks that passed", () => {
    const d = draftSkill({ task: "Fix the failing tests in a Python repo", finalText: "All 12 tests pass now." }, steps);
    expect(d.body).toMatch(/^# Goal\nFix the failing tests in a Python repo\n\n## Steps\n/);
    expect(d.body).toContain("1. Run `git clone https://github.com/x/y repo`");
    expect(d.body).toContain("2. Run `cd repo && pip install -r requirements.txt`\n3. Write `/workspace/repo/fix.py`\n4. Run `cd repo && pytest -q`");
    // The failing pytest attempt and bookkeeping tools aren't steps; repeats are collapsed.
    expect(d.body).not.toContain("5.");
    expect(d.body).not.toMatch(/get_tool_details|send_to_user/);
    expect(d.body).toContain("1 failed attempt");
    expect(d.body).toContain("## Checks\n- `cd repo && pytest -q` succeeds");
    expect(d.body).toContain("All 12 tests pass now.");
    expect(d.name).toMatch(SKILL_NAME);
    expect(d.description.length).toBeLessThanOrEqual(200);
  });

  it("never carries a credential-looking line into the skill", () => {
    const d = draftSkill({ task: "Call the API with gsk_abcdefghijklmnopqrstuvwxyz0123", finalText: null }, [
      bash("curl -H 'Authorization: Bearer ghp_abcdefghijklmnopqrstuvwxyz0123456789' https://api.github.com"),
    ]);
    expect(d.body).not.toMatch(/gsk_|ghp_/);
    expect(d.description).not.toMatch(/gsk_/);
  });

  it("handles a run that used no tools", () => {
    expect(draftSkill({ task: "Explain recursion", finalText: "It calls itself." }, []).body).toContain("answered without tools");
  });
});

describe("matchSkills", () => {
  const skills = [
    { name: "fix-python-tests", description: "Clone a Python repo, run pytest and fix the failing tests" },
    { name: "research", description: "Investigate a question and report findings with evidence" },
    { name: "release-notes", description: "Turn git history into release notes" },
  ];

  it("suggests the skill that shares enough words with the task, best first", () => {
    expect(matchSkills("Please fix the failing tests in github.com/a/b, a python repo", skills).map((s) => s.name)).toEqual(["fix-python-tests"]);
    expect(matchSkills("write release notes for v2", skills).map((s) => s.name)).toEqual(["release-notes"]);
  });

  it("doesn't suggest on one common word or on stop words", () => {
    expect(matchSkills("install python 3.12", skills)).toEqual([]);
    expect(matchSkills("the and with", skills)).toEqual([]);
  });
});

it("skillNameFor stays a valid skill name", () => {
  for (const t of ["Fix the failing tests!", "???", "Über große Dateien prüfen", "a".repeat(300)]) expect(skillNameFor(t)).toMatch(SKILL_NAME);
});
