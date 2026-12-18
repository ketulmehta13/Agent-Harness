"use client";
import { AlertTriangle, ChevronRight, GitBranch, Info, Sparkles } from "lucide-react";
import { useState } from "react";
import { formatCost, formatDuration, unwrapUntrusted } from "@/lib/format";
import type { TimelineItem, ToolItem } from "@/lib/timeline";
import { cn } from "@/lib/utils";
import { Markdown } from "../markdown";
import { ToolBadge } from "../status";

type Props = {
  items: TimelineItem[];
  running: boolean;
  /** Fork from a step: shown on the first item of each saved step up to forkUpTo. */
  onFork?: ((step: number) => void) | undefined;
  forkUpTo?: number;
};

export function Timeline({ items, running, onFork, forkUpTo = 0 }: Props) {
  if (items.length === 0) {
    return <p className="py-10 text-center text-muted-foreground">{running ? "Waiting for the first step…" : "No steps recorded."}</p>;
  }
  const marked = new Set<number>();
  return (
    <ol className="space-y-2">
      {items.map((it) => {
        const step = it.kind === "note" ? 0 : it.step;
        const fork = onFork && step > 0 && step <= forkUpTo && !marked.has(step);
        if (fork) marked.add(step);
        return (
          <li key={it.key} className={cn("animate-in-up", fork && "group/step relative")}>
            {it.kind === "thought" ? <Thought text={it.text} step={it.step} model={it.model} costUsd={it.costUsd} /> : it.kind === "tool" ? <ToolCall item={it} /> : <Note text={it.text} tone={it.tone} />}
            {fork && (
              <button
                type="button"
                onClick={() => onFork(step)}
                // Phones: its own line under the step (no hover, and an overlay would cover the duration).
                // Wider screens: shown on hover over the row's top-right corner, on the card colour.
                className="ml-auto mt-1 flex w-fit items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 sm:absolute sm:right-1 sm:top-1.5 sm:mt-0 sm:bg-card sm:opacity-0 sm:shadow-sm sm:group-hover/step:opacity-100"
                title={`Start a new run that redoes step ${step}`}
              >
                <GitBranch className="size-3" />
                Fork from here
              </button>
            )}
          </li>
        );
      })}
      {running && (
        <li className="flex items-center gap-2 px-1 py-2 text-muted-foreground">
          <span className="size-1.5 animate-pulse rounded-full bg-primary" />
          Working…
        </li>
      )}
    </ol>
  );
}

function Thought({ text, step, model, costUsd }: { text: string; step: number; model?: string | undefined; costUsd?: number | undefined }) {
  return (
    <div className="flex gap-3 rounded-lg px-1 py-2">
      <Sparkles className="mt-0.5 size-4 shrink-0 text-primary" />
      <div className="min-w-0 space-y-1">
        <p className="text-xs text-muted-foreground">
          Step {step}
          {costUsd !== undefined && (
            <span className="font-mono" title={model ? `Model cost of this step (${model})` : "Model cost of this step"}>
              {" "}
              · {formatCost(costUsd)}
            </span>
          )}
        </p>
        <Markdown text={text} />
      </div>
    </div>
  );
}

function ToolCall({ item }: { item: ToolItem }) {
  const [open, setOpen] = useState(false);
  const pending = item.output === undefined;
  const summary = describeInput(item.name, item.input);
  return (
    <div className="surface overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        disabled={pending}
        className="flex w-full items-center gap-2 px-3 py-2 text-left transition-colors duration-150 hover:bg-muted/60 disabled:cursor-default"
      >
        <ChevronRight className={cn("size-4 shrink-0 text-muted-foreground transition-transform duration-150", open && "rotate-90", pending && "opacity-0")} />
        <ToolBadge name={item.name} />
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">{summary}</span>
        {pending ? (
          <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-primary" aria-label="running" />
        ) : (
          <span className={cn("shrink-0 text-xs", item.isError ? "text-danger" : "text-muted-foreground")}>
            {item.isError ? "error · " : ""}
            {formatDuration(item.durationMs)}
            {item.costUsd !== undefined && <span className="font-mono" title="Model cost of the step that made this call"> · {formatCost(item.costUsd)}</span>}
          </span>
        )}
      </button>
      {open && !pending && (
        <pre className="max-h-80 overflow-auto border-t bg-muted/50 px-3 py-2 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words animate-fade">
          {unwrapUntrusted(item.output ?? "")}
        </pre>
      )}
    </div>
  );
}

function Note({ text, tone }: { text: string; tone: "muted" | "warning" | "danger" }) {
  const Icon = tone === "muted" ? Info : AlertTriangle;
  return (
    <p className={cn("flex items-start gap-2 px-1 py-1 text-xs", tone === "muted" ? "text-muted-foreground" : tone === "warning" ? "text-warning" : "text-danger")}>
      <Icon className="mt-px size-3.5 shrink-0" />
      <span className="break-words">{text}</span>
    </p>
  );
}

/** One-line summary of a tool call's input for the collapsed row. */
function describeInput(name: string, input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const o = input as Record<string, unknown>;
  if (typeof o.command === "string") return o.command;
  if (typeof o.path === "string") return o.path;
  if (typeof o.task === "string") return o.task;
  if (typeof o.text === "string") return o.text;
  if (typeof o.query === "string") return o.query;
  return name === "get_tool_details" && Array.isArray(o.names) ? o.names.join(", ") : JSON.stringify(input);
}
