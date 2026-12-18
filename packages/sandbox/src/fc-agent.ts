// Host side of the exec agent that runs inside a Firecracker microVM (packages/sandbox/firecracker/guest-agent.py).
// Transport: Firecracker exposes the guest's vsock as a Unix socket on the host (uds_path). A host client connects,
// sends "CONNECT <port>\n", gets "OK <n>\n", and then talks to whatever listens on that port in the guest.
// Protocol: one JSON request line per connection; the guest answers with JSON lines until a final one.
import { connect, type Socket } from "node:net";

export const AGENT_PORT = 52;

export type AgentRequest =
  | { op: "ping" }
  | { op: "exec"; cmd: string; cwd: string; timeoutMs: number; env?: Record<string, string> }
  | { op: "read"; path: string }
  | { op: "write"; path: string; data: string };

export type AgentReply =
  | { type: "stdout"; data: string }
  | { type: "exit"; exitCode: number; stderr: string }
  | { type: "file"; data: string }
  | { type: "ok" }
  | { type: "error"; message: string };

/** Opens a stream to the guest agent; injectable so tests can stand in for Firecracker and the guest. */
export type AgentDialer = () => Promise<Socket>;

/** Connects to the VM's vsock socket and does Firecracker's CONNECT handshake. Returns the socket paused. */
export function vsockDialer(udsPath: string, port = AGENT_PORT, timeoutMs = 5_000): AgentDialer {
  return () =>
    new Promise<Socket>((resolve, reject) => {
      const sock = connect(udsPath);
      let buf = "";
      const fail = (err: Error) => {
        sock.destroy();
        reject(err);
      };
      const timer = setTimeout(() => fail(new Error(`vsock handshake timed out (${udsPath})`)), timeoutMs);
      sock.once("error", (e) => {
        clearTimeout(timer);
        fail(e);
      });
      sock.once("connect", () => sock.write(`CONNECT ${port}\n`));
      const onData = (chunk: Buffer) => {
        buf += chunk.toString("utf8");
        const nl = buf.indexOf("\n");
        if (nl < 0) return;
        clearTimeout(timer);
        sock.off("data", onData);
        // Paused before resolving: with no listener a flowing socket would drop the next bytes. The caller resumes.
        sock.pause();
        const line = buf.slice(0, nl);
        if (!line.startsWith("OK ")) return fail(new Error(`vsock handshake refused: ${line.slice(0, 100)}`));
        // Anything after the OK line already belongs to the agent's reply.
        const rest = buf.slice(nl + 1);
        if (rest) sock.unshift(Buffer.from(rest, "utf8"));
        resolve(sock);
      };
      sock.on("data", onData);
    });
}

/**
 * Sends one request and collects the replies. `onReply` sees each line (stdout streaming); the promise resolves
 * with the final one (exit, file, ok) and rejects on error, a broken stream or the host-side deadline.
 */
export async function callAgent(dial: AgentDialer, req: AgentRequest, opts: { deadlineMs: number; onReply?: (r: AgentReply) => void }): Promise<AgentReply> {
  const sock = await dial();
  return new Promise<AgentReply>((resolve, reject) => {
    let buf = "";
    let settled = false;
    const finish = (err: Error | null, r?: AgentReply) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      if (err) reject(err);
      else resolve(r!);
    };
    const timer = setTimeout(() => finish(new Error(`sandbox agent did not answer within ${opts.deadlineMs} ms`)), opts.deadlineMs);
    sock.setEncoding("utf8");
    sock.on("data", (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        let r: AgentReply;
        try {
          r = JSON.parse(line) as AgentReply;
        } catch {
          return finish(new Error(`sandbox agent sent a bad line: ${line.slice(0, 100)}`));
        }
        if (r.type === "error") return finish(new Error(`sandbox agent: ${r.message}`));
        opts.onReply?.(r);
        if (r.type !== "stdout") return finish(null, r);
      }
    });
    sock.on("error", (e) => finish(e));
    sock.on("close", () => finish(new Error("sandbox agent closed the connection before answering")));
    sock.resume();
    sock.write(`${JSON.stringify(req)}\n`);
  });
}
