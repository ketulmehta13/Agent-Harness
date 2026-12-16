"use client";
import { SendHorizontal } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

export function ChatInput({ disabled, hint, busy, onSend }: { disabled: boolean; hint: string; busy: boolean; onSend: (text: string) => Promise<unknown> }) {
  const [text, setText] = useState("");
  const send = async () => {
    const t = text.trim();
    if (!t) return;
    await onSend(t);
    setText("");
  };
  return (
    <form
      className="surface-float flex items-end gap-2 p-2"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <Textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          // Enter sends, Shift+Enter adds a line.
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void send();
          }
        }}
        placeholder={hint}
        disabled={disabled}
        rows={1}
        className="max-h-40 min-h-9 resize-none border-0 bg-transparent shadow-none focus-visible:outline-none"
        aria-label="Message the agent"
      />
      <Button type="submit" size="icon" disabled={disabled || busy || !text.trim()} aria-label="Send">
        <SendHorizontal className="size-4" />
      </Button>
    </form>
  );
}
