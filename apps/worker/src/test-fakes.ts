// Test doubles shared by worker tests. Not exported from the package.
import type { ChatRequest, ChatResponse, LLMProvider } from "@harness/llm";
import type { AgentSandbox, ExecOptions, ExecResult } from "@harness/sandbox";

/** In-memory sandbox: files in a Map, exec answered by a handler. */
export class FakeSandbox implements AgentSandbox {
  readonly id = "fake";
  files = new Map<string, string>();
  commands: string[] = [];

  constructor(private handler: (cmd: string) => ExecResult = () => ({ stdout: "", stderr: "", exitCode: 0 })) {}

  async exec(cmd: string, o?: ExecOptions): Promise<ExecResult> {
    this.commands.push(cmd);
    const r = this.handler(cmd);
    o?.onStdout?.(r.stdout);
    return r;
  }
  async readFile(path: string): Promise<string> {
    const v = this.files.get(path);
    if (v === undefined) throw new Error(`no such file: ${path}`);
    return v;
  }
  async writeFile(path: string, data: string): Promise<void> {
    this.files.set(path, data);
  }
  async checkpoint(): Promise<string> {
    return "snap";
  }
  async pause(): Promise<void> {}
  async kill(): Promise<void> {}
}

const usage = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 };

/** Replays scripted responses in order and records every request. */
export class ScriptedLLM implements LLMProvider {
  requests: ChatRequest[] = [];
  constructor(private script: Array<Omit<ChatResponse, "usage" | "model"> & Partial<ChatResponse>>) {}

  async chat(req: ChatRequest): Promise<ChatResponse> {
    // Snapshot: the loop mutates its message array after the call.
    this.requests.push({ ...req, messages: [...req.messages] });
    const next = this.script.shift();
    if (!next) throw new Error("ScriptedLLM: script exhausted");
    return { usage, model: "claude-opus-5-5", ...next } as ChatResponse;
  }
}
