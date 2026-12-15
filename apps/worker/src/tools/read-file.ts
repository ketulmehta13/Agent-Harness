import { z } from "zod";
import { wrapUntrusted } from "../lib/untrusted.js";
import type { Tool } from "./types.js";

const schema = z.strictObject({
  path: z.string().describe("File path in the sandbox, absolute or relative to the working directory."),
});

export const readFileTool: Tool<z.infer<typeof schema>> = {
  name: "read_file",
  description:
    "Read a UTF-8 text file from the sandbox. Long files are truncated; use bash (sed -n, grep) for slices.",
  schema,
  risk: "safe",
  async execute(sbx, { path }) {
    return wrapUntrusted(`file:${path}`, await sbx.readFile(path));
  },
};
