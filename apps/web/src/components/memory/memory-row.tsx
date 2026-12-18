"use client";
// One fact or log entry: shown as text, edited in place, deleted after a confirm.
import { Check, Pencil, Trash2, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

type Props = {
  text: string;
  /** Small print under the text (date, source run). */
  meta?: React.ReactNode;
  maxLength: number;
  busy: boolean;
  onSave: (text: string) => Promise<unknown>;
  onDelete: () => void;
};

export function MemoryRow({ text, meta, maxLength, busy, onSave, onDelete }: Props) {
  const [draft, setDraft] = useState<string | null>(null);

  if (draft !== null) {
    const save = () => void onSave(draft.trim()).then(() => setDraft(null), () => undefined);
    return (
      <li className="space-y-2 px-4 py-3">
        <Textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          maxLength={maxLength}
          rows={3}
          autoFocus
          aria-label="Edit text"
          onKeyDown={(e) => {
            if (e.key === "Escape") setDraft(null);
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save();
          }}
        />
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            {draft.length} / {maxLength}
          </span>
          <div className="flex gap-2">
            <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
              <X className="size-3.5" />
              Cancel
            </Button>
            <Button size="sm" onClick={save} disabled={busy || !draft.trim() || draft.trim() === text}>
              <Check className="size-3.5" />
              Save
            </Button>
          </div>
        </div>
      </li>
    );
  }

  return (
    <li className="group flex items-start gap-3 px-4 py-3">
      <div className="min-w-0 flex-1 space-y-1">
        <p className="whitespace-pre-wrap break-words">{text}</p>
        {meta && <p className="text-xs text-muted-foreground">{meta}</p>}
      </div>
      <div className="flex shrink-0 gap-1 sm:opacity-0 sm:transition-opacity sm:group-focus-within:opacity-100 sm:group-hover:opacity-100">
        <Button size="icon-sm" variant="ghost" aria-label="Edit" onClick={() => setDraft(text)}>
          <Pencil className="size-3.5" />
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label="Delete" onClick={onDelete} disabled={busy}>
          <Trash2 className="size-3.5" />
        </Button>
      </div>
    </li>
  );
}
