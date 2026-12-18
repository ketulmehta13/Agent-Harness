import { Router } from "express";
import { z } from "zod";
import { defaultTools } from "@harness/worker";
import type { AppDeps } from "../lib/deps.js";
import { notFound } from "../lib/http.js";
import { userId } from "../lib/middleware.js";
import { workspaceId } from "../lib/workspace.js";
import { audit } from "../lib/audit.js";

const TOOL_NAMES = defaultTools.map((t) => t.name);

// Hostnames, wildcards (*.example.com), IPs or CIDRs, as E2B's allowOut accepts.
const Host = z.string().trim().min(1).max(253).regex(/^[A-Za-z0-9*.:/-]+$/, "not a host, IP or CIDR");

const Fields = {
  name: z.string().trim().min(1).max(100),
  systemPrompt: z.string().max(20_000),
  model: z.string().trim().min(1).max(200).nullable(),
  tools: z.array(z.string().refine((t) => TOOL_NAMES.includes(t), { message: `known tools: ${TOOL_NAMES.join(", ")}` })).max(50),
  maxSteps: z.number().int().min(1).max(100),
  allowOut: z.array(Host).max(50),
  // Git author for the agent's commits. Null = the agent's name / the owner's account email.
  gitName: z.string().trim().min(1).max(100).nullable(),
  gitEmail: z.email().max(254).nullable(),
};

const CreateAgent = z.object({
  name: Fields.name,
  systemPrompt: Fields.systemPrompt.default(""),
  model: Fields.model.default(null),
  tools: Fields.tools.default([]),
  maxSteps: Fields.maxSteps.default(30),
  allowOut: Fields.allowOut.default([]),
  gitName: Fields.gitName.default(null),
  gitEmail: Fields.gitEmail.default(null),
});
// No defaults here: a PATCH changes only the fields it sends.
const PatchAgent = z.object(Fields).partial();

export function agentRoutes({ db }: AppDeps): Router {
  const r = Router();

  // Agents belong to a workspace: everyone in it sees them; changes need member (app.ts methodPolicy).
  const owned = async (id: string, ws: string) => {
    const agent = await db.agent.findFirst({ where: { id, workspaceId: ws } });
    if (!agent) throw notFound("agent");
    return agent;
  };

  r.get("/", async (_req, res) => {
    res.json({ items: await db.agent.findMany({ where: { workspaceId: workspaceId(res) }, orderBy: { createdAt: "desc" } }) });
  });

  r.get("/:id", async (req, res) => {
    res.json(await owned(req.params.id!, workspaceId(res)));
  });

  r.post("/", async (req, res) => {
    const data = CreateAgent.parse(req.body);
    const agent = await db.agent.create({ data: { ...data, userId: userId(res), workspaceId: workspaceId(res) } });
    await audit(db, res, { action: "agent.create", targetType: "agent", targetId: agent.id, meta: { name: agent.name } });
    res.status(201).json(agent);
  });

  r.patch("/:id", async (req, res) => {
    const patch = PatchAgent.parse(req.body);
    const agent = await owned(req.params.id!, workspaceId(res));
    // Stripped of undefined keys (exactOptionalPropertyTypes): only fields the client sent are written.
    const data = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    const updated = await db.agent.update({ where: { id: agent.id }, data });
    await audit(db, res, { action: "agent.update", targetType: "agent", targetId: agent.id, meta: { name: updated.name, fields: Object.keys(data) } });
    res.json(updated);
  });

  return r;
}
