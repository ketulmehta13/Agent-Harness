// A scripted, OpenAI-compatible model for the E2E suite: the worker talks to it through LLM_BASE_URL with
// the normal OpenAICompatProvider, so runs go through the real workflow, activities and sandbox, but no
// request ever reaches Groq (quota rule). The task picks a script with a marker such as "[e2e:commit]";
// the step within a script is the number of assistant turns already in the conversation.
import { createServer, type Server } from "node:http";

type Msg = { role: string; content?: string | null; tool_calls?: unknown[] };
type Call = { name: string; args: Record<string, unknown> };
// No artificial delays: every reply is immediate, so test time is the harness's own time.
type Reply = { text?: string; calls?: Call[]; status?: number };

const REPO = "/workspace/e2e-repo";
// Attribution the agent "tries" to add: git_commit and the commit-msg hook must both remove it.
const CREDIT = "\n\nCo-Authored-By: Claude <noreply@anthropic.com>\n🤖 Generated with Claude Code";

/** The text of the last tool result, without the <untrusted_content> wrapper. */
function lastToolOutput(messages: Msg[]): string {
  const last = [...messages].reverse().find((m) => m.role === "tool");
  return String(last?.content ?? "").replace(/<\/?untrusted_content[^>]*>/g, "").trim();
}

const SCRIPTS: Record<string, (turn: number, messages: Msg[]) => Reply> = {
  // Commits twice with attribution in the message: first from bash (the commit-msg hook must clean it),
  // then with git_commit (cleans it itself; template agents without that tool get an error instead).
  // The final answer quotes `git log`, so the test can read the real messages.
  commit: (turn, messages) => {
    const bashMsg = `feat: add the date tool${CREDIT}`.replaceAll("\n", "\\n");
    return (
      [
        {
          calls: [
            {
              name: "bash",
              args: {
                command:
                  `mkdir -p ${REPO} && cd ${REPO} && git init -q && printf 'print(1)\\n' > tool.py && git add tool.py && ` +
                  `printf '${bashMsg}\\n' > /tmp/msg && git commit -q -F /tmp/msg && printf 'print(2)\\n' >> tool.py && echo ok`,
              },
            },
          ],
        },
        { calls: [{ name: "git_commit", args: { repoPath: REPO, message: `fix: second line${CREDIT}`, addAll: true } }] },
        { calls: [{ name: "bash", args: { command: `cd ${REPO} && git log --format='%B%n---'` } }] },
        { text: `Committed. Log:\n\n\`\`\`\n${lastToolOutput(messages)}\n\`\`\`` },
      ][turn] ?? { text: "done" }
    );
  },
  // An irreversible tool: the run waits for a human decision.
  approve: (turn, messages) =>
    turn === 0
      ? { calls: [{ name: "git_push", args: { repoPath: "/workspace", remote: "origin", branch: "main" } }] }
      : { text: `Push step finished: ${lastToolOutput(messages).slice(0, 120)}` },
  // Writes a file into ./outputs/, which becomes a downloadable artifact.
  files: (turn) =>
    turn === 0
      ? { calls: [{ name: "write_file", args: { path: "outputs/report.txt", content: "E2E report: all good\n" } }] }
      : { text: "Wrote outputs/report.txt." },
  // Splits the work over two helpers (multi-agent run tree).
  helpers: (turn) =>
    turn === 0
      ? {
          calls: [
            {
              name: "delegate_parallel",
              args: { subtasks: [{ title: "Part one", task: "Say hello from part one." }, { title: "Part two", task: "Say hello from part two." }] },
            },
          ],
        }
      : { text: "Both helpers reported back." },
  // Sends the user a message mid-run (Messages inbox).
  send: (turn) =>
    turn === 0 ? { calls: [{ name: "send_to_user", args: { text: "E2E note: the nightly check passed." } }] } : { text: "Sent the note." },
  // A bad request the provider does not retry: the run fails (replay / error states).
  fail: () => ({ status: 400 }),
};

function reply(body: { messages: Msg[]; tools?: unknown[] }): Reply {
  const system = String(body.messages.find((m) => m.role === "system")?.content ?? "");
  // Tool-less side calls: memory pass wants JSON ops, summaries want text.
  if (!body.tools?.length) return { text: system.includes('{"ops"') ? '{"ops": []}' : "Summary of the earlier steps." };
  const users = body.messages.filter((m) => m.role === "user").map((m) => String(m.content ?? ""));
  const name = users.join("\n").match(/\[e2e:([a-z]+)\]/)?.[1];
  const turn = body.messages.filter((m) => m.role === "assistant").length;
  const script = name ? SCRIPTS[name] : undefined;
  return script ? script(turn, body.messages) : { text: "**Done.** This is the E2E model's answer." };
}

let seq = 0;
function completion(r: Reply) {
  const calls = (r.calls ?? []).map((c) => ({ id: `call_${++seq}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }));
  return {
    id: `cmpl_${seq}`,
    model: "e2e-mock",
    choices: [{ finish_reason: calls.length ? "tool_calls" : "stop", message: { content: r.text ?? null, ...(calls.length ? { tool_calls: calls } : {}) } }],
    usage: { prompt_tokens: 100, completion_tokens: 20 },
  };
}

export function startMockLlm(port: number): Promise<Server> {
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      if (req.method !== "POST" || !req.url?.endsWith("/chat/completions")) {
        res.writeHead(404).end();
        return;
      }
      const r = reply(JSON.parse(raw));
      if (r.status) {
        res.writeHead(r.status, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "E2E scripted failure" } }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(completion(r)));
    });
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}
