// send_to_user: the run's only user-visible output (the dashboard's Messages tab, notifications).
// Everything else (tool output, reasoning, the final answer) is the agent's working log.
import { prisma } from "@harness/db";
import { z } from "zod";
import type { Tool } from "./types.js";

export const SEND_TO_USER = "send_to_user";

const schema = z.strictObject({ text: z.string().min(1).max(4_000).describe("The message, in plain text or markdown.") });

export const sendToUserTool: Tool<z.infer<typeof schema>> = {
  name: SEND_TO_USER,
  description:
    "Send a message to the user. This is the ONLY way the user sees anything from you: use it for results, questions you can't resolve, and anything they must know.",
  schema,
  risk: "safe",
  async execute(_sbx, { text }, ctx) {
    // Keyed on the tool call's step index: a retried activity updates the same row, never sends twice.
    await prisma.userMessage.upsert({
      where: { runId_index: { runId: ctx.runId, index: ctx.index } },
      create: { runId: ctx.runId, index: ctx.index, text },
      update: { text },
    });
    ctx.emit?.({ type: "user_message", text });
    return "Sent to the user.";
  },
};
