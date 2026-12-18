import { Router } from "express";
import type { PrismaClient } from "@harness/db";
import { TemplateAgentSchema, TemplateFieldSchema, type TaskTemplate } from "@harness/shared";
import type { AppDeps } from "../lib/deps.js";
import { notFound } from "../lib/http.js";
import { workspaceId } from "../lib/workspace.js";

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
    res.json({ items: rows.map(toTemplate) });
  });
  r.get("/:id", async (req, res) => {
    const t = await loadTemplate(db, req.params.id!, workspaceId(res));
    if (!t) throw notFound("template");
    res.json(t);
  });
  return r;
}
