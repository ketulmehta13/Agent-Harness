import { z } from "zod";
import type { Tool } from "./types.js";

const schema = z.strictObject({
  path: z.string().describe("File path in the sandbox, absolute or relative to the working directory."),
  content: z.string().describe("Full file content. Overwrites the file; parent dirs are created."),
});

export const writeFileTool: Tool<z.infer<typeof schema>> = {
  name: "write_file",
  description: "Create or overwrite a UTF-8 text file in the sandbox. Parent directories are created.",
  schema,
  risk: "review",
  async execute(sbx, { path, content }) {
    await sbx.writeFile(path, content);
    return `Wrote ${content.length} chars to ${path}.`;
  },
};
