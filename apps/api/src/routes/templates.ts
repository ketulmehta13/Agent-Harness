import { randomBytes } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import type { PrismaClient } from "@harness/db";
import { TemplateAgentSchema, TemplateFieldSchema, templateSlots, type TaskTemplate, type TemplateField } from "@harness/shared";
import { audit } from "../lib/audit.js";
import type { AppDeps } from "../lib/deps.js";
import { HttpError, notFound } from "../lib/http.js";
import { workspaceId } from "../lib/workspace.js";

/** Template ids are global slugs (built-ins use plain ones); a workspace template gets a random suffix. */
export function newTemplateId(title: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "template";
  return `${slug}-${randomBytes(3).toString("hex")}`;
}

/** Fields for each {{slot}} in the prompt: the ones given, else a required text field per slot. */
export function fieldsForPrompt(prompt: string, given: TemplateField[] = []): TemplateField[] {
  const slots = templateSlots(prompt);
  const extra = given.filter((f) => !slots.includes(f.name)).map((f) => f.name);
  if (extra.length) throw new HttpError(400, `fields not used in the prompt: ${extra.join(", ")}`);
  return slots.map(
    (name) =>
      given.find((f) => f.name === name) ?? {
        name,
        label: name.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()),
        type: "textarea",
        required: true,
        maxLength: 2_000,
      },
  );
}

const CreateTemplate = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2_000).default(""),
  category: z.string().trim().min(1).max(60).default("Custom"),
  icon: z.string().regex(/^[A-Za-z][A-Za-z0-9]{0,40}$/).default("FileText"),
  prompt: z.string().trim().min(1).max(20_000),
  fields: z.array(TemplateFieldSchema).max(20).optional(),
  agent: TemplateAgentSchema.default(TemplateAgentSchema.parse({})),
});

/** A Template row with its JSON columns checked, so a bad row fails loudly instead of rendering wrong. */
/** Built-in templates, plus the workspace's own when one is given. */
export async function loadTemplate(db: PrismaClient, id: string, workspaceId?: string): Promise<TaskTemplate | null> {
  const row = await db.template.findFirst({ where: { id, OR: [{ workspaceId: null }, ...(workspaceId ? [{ workspaceId }] : [])] } });
  return row ? toTemplate(row) : null;
}

function toTemplate(row: { id: string; title: string; description: string; category: string; icon: string; prompt: string; fields: unknown; agent: unknown }): TaskTemplate {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    category: row.category,
    icon: row.icon,
    prompt: row.prompt,
    fields: TemplateFieldSchema.array().parse(row.fields),
    agent: TemplateAgentSchema.parse(row.agent),
  };
}

/** GET /templates, GET /templates/:id. Starting one is POST /runs with { template: { id, values } }. */
export function templateRoutes({ db }: AppDeps): Router {
  const r = Router();
  r.get("/", async (_req, res) => {
    const rows = await db.template.findMany({ where: { OR: [{ workspaceId: null }, { workspaceId: workspaceId(res) }] }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }] });
    res.json({ items: rows.map((row) => ({ ...toTemplate(row), custom: row.workspaceId !== null })) });
  });
  r.get("/:id", async (req, res) => {
    const t = await loadTemplate(db, req.params.id!, workspaceId(res));
    if (!t) throw notFound("template");
    res.json(t);
  });

  // Templates owned by the workspace (feature 20: something to publish). Members and up (methodPolicy).
  r.post("/", async (req, res) => {
    const body = CreateTemplate.parse(req.body);
    const fields = fieldsForPrompt(body.prompt, body.fields);
    const row = await db.template.create({
      data: { id: newTemplateId(body.title), workspaceId: workspaceId(res), title: body.title, description: body.description, category: body.category, icon: body.icon, prompt: body.prompt, fields, agent: body.agent, sortOrder: 1000 },
    });
    await audit(db, res, { action: "template.create", targetType: "template", targetId: row.id, meta: { title: row.title } });
    res.status(201).json(toTemplate(row));
  });

  // Built-ins (workspaceId null) are never matched, so they cannot be deleted.
  r.delete("/:id", async (req, res) => {
    const { count } = await db.template.deleteMany({ where: { id: req.params.id!, workspaceId: workspaceId(res) } });
    if (!count) throw notFound("template");
    await audit(db, res, { action: "template.delete", targetType: "template", targetId: req.params.id! });
    res.json({ ok: true });
  });
  return r;
}
