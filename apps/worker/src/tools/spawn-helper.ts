import { z } from "zod";
import type { Tool } from "./types.js";

export const SPAWN_HELPER = "spawn_helper";

export const spawnHelperSchema = z.strictObject({
  task: z.string().min(1).max(4_000).describe("A self-contained task: the helper sees only this text, not your conversation."),
});

/**
 * Delegation. The workflow itself runs this one: it starts a child workflow (a helper agent with its
 * own fresh context, sharing this run's sandbox) and returns the helper's short report. Child
 * workflows can only be started from workflow code, so execute() here is never called.
 */
export const spawnHelperTool: Tool<z.infer<typeof spawnHelperSchema>> = {
  name: SPAWN_HELPER,
  description:
    "Delegate a self-contained subtask (e.g. research or investigation) to a helper agent with a fresh context. It shares your sandbox files, can't spawn helpers or push, has at most 10 steps, and returns a short report.",
  schema: spawnHelperSchema,
  risk: "review",
  execute() {
    return Promise.reject(new Error("spawn_helper is run by the workflow, not as an activity"));
  },
};
