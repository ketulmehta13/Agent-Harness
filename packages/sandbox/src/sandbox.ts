export type ExecResult = { stdout: string; stderr: string; exitCode: number };

export type ExecOptions = {
  timeoutMs?: number;
  onStdout?: (s: string) => void;
  /**
   * Extra env vars for this one command only (workspace secrets, feature 17). Never written to the
   * sandbox's files or its default env, and never put in a host command line.
   */
  env?: Record<string, string>;
};

/**
 * Where agent-generated commands run. Never the host.
 * Implementations: LocalDockerSandbox (dev), E2BSandbox (Phase 2).
 */
export interface AgentSandbox {
  readonly id: string;
  exec(cmd: string, o?: ExecOptions): Promise<ExecResult>;
  readFile(path: string): Promise<string>;
  writeFile(path: string, data: string): Promise<void>;
  screenshot?(): Promise<Uint8Array>;
  /**
   * One-line description of the environment (OS, working dir, network) for the system prompt.
   * Not in the original spec: E2B and Docker differ, and the model should be told the truth.
   */
  describe?(): string;
  /** Returns a snapshot id. `name`, where supported, makes a retried checkpoint reuse the same id. */
  checkpoint(name?: string): Promise<string>;
  pause(): Promise<void>;
  kill(): Promise<void>;
}
