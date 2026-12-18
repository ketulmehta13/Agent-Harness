import { z } from "zod";
import type { Tool } from "./types.js";

export const DELEGATE_PARALLEL = "delegate_parallel";
/** Fan-out bounds: fewer than 2 is spawn_helper; more than 6 costs more than it saves. */
export const PARALLEL_MIN = 2;
export const PARALLEL_MAX = 6;

export const delegateParallelSchema = z.strictObject({
  subtasks: z
    .array(
      z.strictObject({
        title: z.string().min(1).max(80).describe("Short label shown in the run tree, e.g. 'Benchmark parser'."),
        task: z.string().min(1).max(4_000).describe("A self-contained task: the helper sees only this text, not your conversation."),
      }),
    )
    .min(PARALLEL_MIN)
    .max(PARALLEL_MAX),
});

/**
 * Orchestration (feature 22). The model plans: it splits a task into independent parts and calls this once.
 * The workflow runs one helper child workflow per part, a few at a time (the run's concurrency limit), and
 * returns all reports in one result for the model to merge. Like spawn_helper, only workflow code can start
 * child workflows, so execute() here is never called.
 */
export const delegateParallelTool: Tool<z.infer<typeof delegateParallelSchema>> = {
  name: DELEGATE_PARALLEL,
  description:
    "Split work into 2-6 independent parts and run them at the same time, one helper agent per part (fresh context, shared sandbox, at most 10 steps each, can't push or delegate). Returns every helper's report together; merge them into your answer. Use only when the parts don't depend on each other.",
  schema: delegateParallelSchema,
  risk: "review",
  execute() {
    return Promise.reject(new Error("delegate_parallel is run by the workflow, not as an activity"));
  },
};
