// What an in-process worker needs (the eval runner starts its own on a separate task queue).
// Kept apart from harness.ts so importing the signals (the API does) doesn't load every activity.
import { fileURLToPath } from "node:url";

export * as activities from "./activities/index.js";
export const workflowsPath = fileURLToPath(new URL("./workflows/index.ts", import.meta.url));
