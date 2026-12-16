import { MessageSquare } from "lucide-react";
import { timeAgo } from "@/lib/format";

/** send_to_user output: the only thing the agent addresses to the user. */
export function MessagesPanel({ messages }: { messages: { key: string; text: string; at?: string }[] }) {
  if (messages.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 py-10 text-center text-muted-foreground">
        <MessageSquare className="size-5" />
        <p>No messages yet. The agent sends results here with send_to_user.</p>
      </div>
    );
  }
  return (
    <ul className="space-y-3">
      {messages.map((m) => (
        <li key={m.key} className="rounded-lg border bg-card p-3 animate-in-up">
          <p className="whitespace-pre-wrap break-words">{m.text}</p>
          {m.at && <p className="mt-2 text-xs text-muted-foreground">{timeAgo(m.at)}</p>}
        </li>
      ))}
    </ul>
  );
}
