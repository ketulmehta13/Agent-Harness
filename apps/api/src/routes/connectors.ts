// MCP connectors: CRUD, plus "discover" (list a server's tools so the user can pick the allowed ones).
// Tokens are never stored or returned: a connector names an MCP_* env var, and the API reports only
// whether that variable is set (rule 4).
import { Router } from "express";
import { z } from "zod";
import { Prisma, type Connector } from "@harness/db";
import { AUTH_ENV_PATTERN, CONNECTOR_NAME_PATTERN, CONNECTOR_PRESETS, connectorUrlProblem, listServerTools } from "@harness/mcp";
import type { AppDeps } from "../lib/deps.js";
import { conflict, HttpError, notFound } from "../lib/http.js";
import { userId } from "../lib/middleware.js";
import { audit } from "../lib/audit.js";

const Url = z
  .string()
  .trim()
  .max(500)
  .superRefine((v, ctx) => {
    const problem = connectorUrlProblem(v);
    if (problem) ctx.addIssue({ code: "custom", message: `URL ${problem}` });
  });
const AuthEnv = z.string().trim().regex(AUTH_ENV_PATTERN, "must be an env var name starting with MCP_ (e.g. MCP_GITHUB_TOKEN)").nullable();

const Fields = {
  name: z.string().trim().regex(CONNECTOR_NAME_PATTERN, "lowercase letters, digits, - and _, starting with a letter (max 24)"),
  url: Url,
  authEnv: AuthEnv,
  allowedTools: z.array(z.string().trim().min(1).max(128)).max(100),
  risk: z.enum(["safe", "review", "irreversible"]),
  agentId: z.string().min(1).nullable(),
  enabled: z.boolean(),
};
const Create = z.object({
  ...Fields,
  authEnv: Fields.authEnv.default(null),
  allowedTools: Fields.allowedTools.default([]),
  risk: Fields.risk.default("review"),
  agentId: Fields.agentId.default(null),
  enabled: Fields.enabled.default(true),
});
const Patch = z.object(Fields).partial();
const Discover = z.object({ url: Url, authEnv: AuthEnv.default(null) });

const view = (c: Connector) => ({ ...c, tokenSet: c.authEnv ? Boolean(process.env[c.authEnv]?.trim()) : null });

export function connectorRoutes({ db }: AppDeps): Router {
  const r = Router();

  const owned = async (id: string, uid: string) => {
    const c = await db.connector.findFirst({ where: { id, userId: uid } });
    if (!c) throw notFound("connector");
    return c;
  };
  const checkAgent = async (agentId: string | null | undefined, uid: string) => {
    if (agentId && !(await db.agent.findFirst({ where: { id: agentId, userId: uid } }))) throw notFound("agent");
  };
  const unique = async <T>(work: Promise<T>): Promise<T> => {
    try {
      return await work;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw conflict("a connector with this name already exists");
      throw err;
    }
  };

  r.get("/", async (_req, res) => {
    const items = await db.connector.findMany({ where: { userId: userId(res) }, orderBy: { name: "asc" } });
    res.json({ items: items.map(view), presets: CONNECTOR_PRESETS.map((p) => ({ ...p, tokenSet: Boolean(process.env[p.authEnv]?.trim()) })) });
  });

  r.post("/", async (req, res) => {
    const data = Create.parse(req.body);
    const uid = userId(res);
    await checkAgent(data.agentId, uid);
    const created = await unique(db.connector.create({ data: { ...data, userId: uid } }));
    await audit(db, res, { action: "connector.create", workspaceId: "personal", targetType: "connector", targetId: created.id, meta: { name: created.name } });
    res.status(201).json(view(created));
  });

  r.patch("/:id", async (req, res) => {
    const patch = Patch.parse(req.body);
    const uid = userId(res);
    const c = await owned(req.params.id!, uid);
    await checkAgent(patch.agentId, uid);
    // Only the fields the client sent (exactOptionalPropertyTypes: no undefined keys).
    const data = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    const updated = await unique(db.connector.update({ where: { id: c.id }, data }));
    await audit(db, res, { action: "connector.update", workspaceId: "personal", targetType: "connector", targetId: c.id, meta: { name: updated.name, fields: Object.keys(data) } });
    res.json(view(updated));
  });

  r.delete("/:id", async (req, res) => {
    const c = await owned(req.params.id!, userId(res));
    await db.connector.delete({ where: { id: c.id } });
    await audit(db, res, { action: "connector.delete", workspaceId: "personal", targetType: "connector", targetId: c.id, meta: { name: c.name } });
    res.status(204).end();
  });

  // Lists the server's tools (names + first line of each description) for the picker. Works before saving.
  r.post("/discover", async (req, res) => {
    const { url, authEnv } = Discover.parse(req.body);
    try {
      const tools = await listServerTools({ id: "discover", name: "discover", url, authEnv });
      res.json({ tools: tools.map((t) => ({ name: t.name, description: (t.description.split("\n")[0] ?? "").slice(0, 300) })) });
    } catch (err) {
      // The server's own answer can be anything: report a short reason, not its body.
      const reason = err instanceof Error ? err.message.slice(0, 200) : "unknown error";
      throw new HttpError(502, `couldn't list tools: ${reason}`);
    }
  });

  return r;
}
