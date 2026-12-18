import type { RunRequest } from "@harness/shared";
import { checkTemplateValues, renderTemplate, templateSlots, TemplateFieldSchema } from "@harness/shared";
import { describe, expect, it } from "vitest";
import { BUILT_IN_TEMPLATES } from "../src/services/templates.js";
import { call, setupApi, signUp } from "./helpers.js";

const ctx = setupApi();
const started = () => ctx.control.calls.filter((c) => c.op === "start").map((c) => c.args[0] as RunRequest);

describe("GET /templates", () => {
  it("lists the five built-in templates in order, with their fields", async () => {
    const { token } = await signUp(ctx);
    const r = await call(ctx, "GET", "/templates", { token });
    expect(r.status).toBe(200);
    expect(r.body.items.map((t: { id: string }) => t.id)).toEqual(BUILT_IN_TEMPLATES.map((t) => t.id));
    expect(r.body.items[0].fields[0]).toMatchObject({ name: "repoUrl", type: "url", required: true });
    expect((await call(ctx, "GET", "/templates/analyze-csv", { token })).body.title).toBe("Analyze a CSV");
    expect((await call(ctx, "GET", "/templates/nope", { token })).status).toBe(404);
    expect((await call(ctx, "GET", "/templates")).status).toBe(401);
  });
});

describe("POST /runs from a template", () => {
  it("runs with the defaults alone (two clicks) and fills the prompt on the server", async () => {
    const { token, userId } = await signUp(ctx);
    const t = BUILT_IN_TEMPLATES.find((x) => x.id === "python-script")!;
    const values = Object.fromEntries(t.fields.map((f) => [f.name, f.default ?? ""]));
    const r = await call(ctx, "POST", "/runs", { token, body: { template: { id: t.id, values } } });
    expect(r.status).toBe(202);
    const [req] = started();
    expect(req).toMatchObject({ userId, templateId: "python-script", source: "api" });
    expect(req!.task).toContain("Read a list of dates in mixed formats");
    expect(req!.task).not.toMatch(/\{\{/);
  });

  it("refuses missing required values, non-https URLs and unknown templates", async () => {
    const { token } = await signUp(ctx);
    const bad = await call(ctx, "POST", "/runs", { token, body: { template: { id: "fix-failing-tests", values: { repoUrl: "http://example.com/x" } } } });
    expect(bad.status).toBe(400);
    expect(bad.body.issues).toEqual([{ path: "repoUrl", message: "Repository URL must be an https:// URL" }]);
    const missing = await call(ctx, "POST", "/runs", { token, body: { template: { id: "analyze-csv", values: { question: "x" } } } });
    expect(missing.body.issues[0]).toMatchObject({ path: "csv" });
    expect((await call(ctx, "POST", "/runs", { token, body: { template: { id: "nope", values: {} } } })).status).toBe(404);
    expect(started()).toHaveLength(0);
  });

  it("takes either a task or a template, not both or neither", async () => {
    const { token } = await signUp(ctx);
    expect((await call(ctx, "POST", "/runs", { token, body: { task: "x", template: { id: "analyze-csv", values: {} } } })).status).toBe(400);
    expect((await call(ctx, "POST", "/runs", { token, body: {} })).status).toBe(400);
    expect((await call(ctx, "POST", "/runs", { token, body: { task: "plain task" } })).status).toBe(202);
    expect(started()[0]!.templateId).toBeUndefined();
  });
});

describe("built-in templates", () => {
  it("are well formed: every slot has a field, every field is used, and the defaults pass the checks", () => {
    for (const t of BUILT_IN_TEMPLATES) {
      for (const f of t.fields) TemplateFieldSchema.parse(f);
      expect(templateSlots(t.prompt).sort(), t.id).toEqual(t.fields.map((f) => f.name).sort());
      const defaults = Object.fromEntries(t.fields.map((f) => [f.name, f.default ?? ""]));
      expect(checkTemplateValues(t.fields, defaults), t.id).toEqual({});
    }
  });

  it("render optional blanks as (not given) and leave unknown slots alone", () => {
    const fields = [TemplateFieldSchema.parse({ name: "a", label: "A", type: "text", required: false })];
    expect(renderTemplate("x {{a}} {{ b }}", fields, {})).toBe("x (not given) {{ b }}");
    expect(renderTemplate("x {{ a }}", fields, { a: "  hi " })).toBe("x hi");
  });
});
