// Workspace secrets for the agent (feature 17). The model only ever handles names: list_secrets shows which
// exist, and bash_with_secrets declares the ones a command needs. executeToolCall decrypts those, passes
// them as env vars to that one command, and scrubs their values from the output.
import { SECRET_NAME } from "@harness/shared";
import { z } from "zod";
import { runCommand } from "./bash.js";
import type { Tool } from "./types.js";

export const listSecretsTool: Tool<Record<string, never>> = {
  name: "list_secrets",
  description:
    "List the names of this workspace's secrets (API tokens and the like). Values are never shown: " +
    "use bash_with_secrets to run a command that needs them.",
  schema: z.strictObject({}),
  risk: "safe",
  async execute(_sbx, _input, ctx) {
    const names = (await ctx.secrets?.names()) ?? [];
    return names.length ? `Secrets in this workspace: ${names.join(", ")}` : "This workspace has no secrets. An owner can add them on the workspace page.";
  },
};

const schema = z.strictObject({
  command: z.string().describe("Shell command to run. Read each secret from its env var, e.g. \"$GITHUB_TOKEN\"."),
  secrets: z
    .array(z.string().regex(SECRET_NAME, "secret names are UPPER_SNAKE_CASE"))
    .min(1)
    .max(10)
    .describe("Names of the workspace secrets this command needs (see list_secrets)."),
});

export const bashWithSecretsTool: Tool<z.infer<typeof schema>> = {
  name: "bash_with_secrets",
  description:
    "Run a shell command in the sandbox with some workspace secrets set as env vars, for this command only. " +
    "Name the secrets it needs; refer to them as $NAME in the command. Never print a secret: any value that " +
    "appears in the output is replaced with [secret NAME]. Live output is not streamed for these commands.",
  schema,
  risk: "review",
  secretNames: (input) => input.secrets,
  execute: (sbx, { command }, ctx) => runCommand(sbx, command, ctx),
};
