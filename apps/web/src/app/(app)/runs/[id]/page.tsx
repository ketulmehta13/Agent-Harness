"use client";
// The live run screen: saved history (GET /runs/:id) + live SSE events, merged in lib/timeline.
// Events also trigger a short-debounced refetch, so saved steps replace their live versions.
import type { RunEvent } from "@harness/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { BookmarkPlus, GitBranch, RotateCcw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ApprovalBanner } from "@/components/runs/approval-banner";
import { ChatInput } from "@/components/runs/chat-input";
import { FilesPanel } from "@/components/runs/files-panel";
import { ForkDialog } from "@/components/runs/fork-dialog";
import { LiveView } from "@/components/runs/live-view";
import { MessagesPanel } from "@/components/runs/messages-panel";
import { RunDownloads } from "@/components/runs/run-downloads";
import { RunHeader } from "@/components/runs/run-header";
import { RunTree } from "@/components/runs/run-tree";
import { SaveSkillDialog } from "@/components/runs/save-skill-dialog";
import { TerminalPanel } from "@/components/runs/terminal-panel";
import { Timeline } from "@/components/runs/timeline";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { keys, useRun, useRunActions } from "@/hooks/queries";
import { useRunStream, type StreamState } from "@/hooks/use-run-stream";
import { ApiError } from "@/lib/api";
import { roleAtLeast } from "@harness/shared/workspace";
import { foldLive, isActive, TERMINAL, type Live } from "@/lib/run-live";
import { terminalText } from "@/lib/terminal";
import { fromSteps, withLive } from "@/lib/timeline";

const DEFAULT_MAX_STEPS = 30;
const REFETCH_EVENTS = new Set<RunEvent["type"]>(["llm", "tool_result", "status", "user_message", "approval_needed"]);

export default function RunPage() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const run = useRun(id);
  const actions = useRunActions(id);
  const router = useRouter();
  /** Step the fork dialog opens at; null = closed. */
  const [forkAt, setForkAt] = useState<number | null>(null);
  const [savingSkill, setSavingSkill] = useState(false);

  const [events, setEvents] = useState<RunEvent[]>([]);
  const [live, setLive] = useState<Live>({});
  const [stdout, setStdout] = useState<Record<number, string>>({});
  const [stream, setStream] = useState<StreamState>("connecting");
  const refetchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const onEvent = useCallback(
    (e: RunEvent) => {
      if (e.type === "stdout") {
        setStdout((s) => ({ ...s, [e.step]: (s[e.step] ?? "") + e.chunk }));
        return;
      }
      setLive((l) => foldLive(l, e));
      if (e.type !== "usage") setEvents((ev) => (ev.length > 2_000 ? [...ev.slice(-1_000), e] : [...ev, e]));
      if (REFETCH_EVENTS.has(e.type)) {
        clearTimeout(refetchTimer.current);
        refetchTimer.current = setTimeout(() => void qc.invalidateQueries({ queryKey: keys.run(id) }), 400);
      }
    },
    [id, qc],
  );

  const data = run.data;
  // A final status saved in the database wins over the live one: if the stream missed the last event
  // (a reconnect at the wrong moment), the page must not stay on "Running" forever.
  const status = data && TERMINAL.includes(data.status) ? data.status : (live.status ?? data?.status ?? "QUEUED");
  useRunStream(id, Boolean(data) && isActive(data?.status ?? "QUEUED"), onEvent, setStream);

  const base = useMemo(() => fromSteps(data?.steps ?? []), [data?.steps]);
  const items = useMemo(() => withLive(base, events), [base, events]);
  const term = useMemo(() => terminalText(items, stdout), [items, stdout]);
  const step = Math.max(base.lastStep, ...events.map((e) => (e.type === "llm" ? e.step : 0)));
  const model = data?.agent?.model ?? [...(data?.steps ?? [])].reverse().find((s) => s.kind === "llm" && s.name && !s.name.includes(":"))?.name ?? undefined;

  // Pending approval: from the live stream, or (after a reload) the saved PENDING row.
  const savedPending = data?.approvals.findLast((a) => a.status === "PENDING");
  const approval =
    live.approval !== undefined
      ? live.approval
      : savedPending && status === "WAITING_APPROVAL"
        ? { approvalId: savedPending.id, action: `${savedPending.tool} ${JSON.stringify(savedPending.input)}` }
        : null;

  const messages = useMemo(() => {
    const saved = (data?.userMessages ?? []).map((m) => ({ key: m.id, text: m.text, at: m.createdAt }));
    const seen = new Set(saved.map((m) => m.text));
    const fresh = events.flatMap((e, i) => (e.type === "user_message" && !seen.has(e.text) ? [{ key: `live-${i}`, text: e.text }] : []));
    return [...saved, ...fresh];
  }, [data?.userMessages, events]);

  // Agent steps (not housekeeping calls), numbered the way the API's fork counts them.
  const agentSteps = useMemo(
    () =>
      (data?.steps ?? [])
        .filter((s) => s.kind === "llm" && !s.name?.startsWith("compaction:") && !s.name?.startsWith("memory_pass:"))
        .map((s, i) => ({ step: i + 1, index: s.index })),
    [data?.steps],
  );

  if (run.isLoading) return <RunSkeleton />;
  if (run.error || !data) {
    return <p className="py-20 text-center text-muted-foreground">{run.error instanceof ApiError && run.error.status === 404 ? "Run not found." : "Couldn't load this run."}</p>;
  }

  const active = isActive(status);
  // Threads are conversations of many turns: fork and replay are for one-off runs.
  // What the caller may do here: their role in the run's workspace (feature 16). Older APIs send none: allow.
  const role = data.yourRole ?? "owner";
  const canChange = roleAtLeast(role, "member");
  const canApprove = roleAtLeast(role, "approver");
  const canFork = canChange && !data.threadId && agentSteps.length > 0;
  // A run that finished well can be kept as a skill (a thread that answered counts). Skills are personal: viewers too.
  const canSaveSkill = status === "COMPLETED" || (status === "IDLE" && Boolean(data.finalText));
  const canReplay = canChange && !data.threadId && (status === "FAILED" || status === "CANCELLED");
  const replay = () =>
    actions.replay.mutate(undefined, {
      onSuccess: (r) => {
        toast.success("Replay started");
        router.push(`/runs/${r.runId}`);
      },
      onError: (err) => toast.error(err.message),
    });
  const decide = (approved: boolean) =>
    approval &&
    actions.decide.mutate(
      { approvalId: approval.approvalId, approved },
      {
        onSuccess: () => {
          setLive((l) => ({ ...l, approval: null }));
          toast.success(approved ? "Approved" : "Rejected");
        },
        onError: (err) => toast.error(err.message),
      },
    );

  return (
    <div className={active ? "space-y-5 pb-24" : "space-y-5"}>
      <RunHeader
        id={data.id}
        task={data.task}
        status={status}
        model={model}
        agentName={data.agent?.name}
        costUsd={live.costUsd ?? data.costUsd}
        step={step}
        maxSteps={data.agent?.maxSteps ?? DEFAULT_MAX_STEPS}
        source={data.source}
        stream={active ? stream : "closed"}
        canCancel={active && canChange}
        cancelling={actions.cancel.isPending}
        onCancel={() => actions.cancel.mutate(undefined, { onSuccess: () => toast("Cancelling…"), onError: (err) => toast.error(err.message) })}
        forkOf={data.forkOfRunId ? { runId: data.forkOfRunId, step: data.forkAtStep ?? null } : undefined}
        actions={
          <>
            {canReplay && (
              <Button variant="outline" size="sm" onClick={replay} disabled={actions.replay.isPending}>
                <RotateCcw className="size-3.5" />
                Replay
              </Button>
            )}
            {canSaveSkill && (
              <Button variant="outline" size="sm" onClick={() => setSavingSkill(true)}>
                <BookmarkPlus className="size-3.5" />
                Save as skill
              </Button>
            )}
            {canFork && (
              <Button variant="outline" size="sm" onClick={() => setForkAt(agentSteps.length)}>
                <GitBranch className="size-3.5" />
                Fork
              </Button>
            )}
          </>
        }
      />
      <SaveSkillDialog runId={data.id} open={savingSkill} onOpenChange={setSavingSkill} />
      <ForkDialog
        runId={data.id}
        task={data.task}
        steps={agentSteps}
        checkpoints={(data.checkpoints ?? []).map((c) => c.stepIndex)}
        at={forkAt}
        onClose={() => setForkAt(null)}
      />
      {approval && canApprove && <ApprovalBanner action={approval.action} busy={actions.decide.isPending} onDecide={decide} />}
      {approval && !canApprove && (
        <p className="surface mb-4 p-3 text-sm text-muted-foreground" role="status">
          Waiting for an approver: {approval.action}
        </p>
      )}
      {data.error && status === "FAILED" && <p className="rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-danger">{data.error}</p>}
      <RunTree runId={data.id} live={active} />

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <section aria-label="Steps" className="min-w-0">
          <h2 className="mb-3 text-[15px] font-semibold">Steps</h2>
          <Timeline items={items} running={status === "RUNNING"} onFork={canFork ? setForkAt : undefined} forkUpTo={agentSteps.length} />
        </section>
        <section aria-label="Output" className="min-w-0 lg:sticky lg:top-20 lg:self-start">
          <Tabs defaultValue={run.data?.desktop ? "live" : "terminal"}>
            <TabsList>
              {run.data?.desktop && <TabsTrigger value="live">Live view</TabsTrigger>}
              <TabsTrigger value="terminal">Terminal</TabsTrigger>
              <TabsTrigger value="files">Files</TabsTrigger>
              <TabsTrigger value="messages">Messages{messages.length ? ` (${messages.length})` : ""}</TabsTrigger>
            </TabsList>
            {/* forceMount keeps the terminal alive (and its scrollback) while another tab is open. */}
            <TabsContent value="terminal" forceMount className="surface mt-3 p-2 data-[state=inactive]:hidden">
              <TerminalPanel text={term} chatOpen={active} />
            </TabsContent>
            {run.data?.desktop && (
              <TabsContent value="live" className="surface mt-3 p-3">
                <LiveView runId={id} status={status} />
              </TabsContent>
            )}
            <TabsContent value="files" className="surface mt-3 p-3">
              <RunDownloads runId={id} active={active} />
              <FilesPanel items={items} />
            </TabsContent>
            <TabsContent value="messages" className="surface mt-3 p-3">
              <MessagesPanel messages={messages} />
            </TabsContent>
          </Tabs>
        </section>
      </div>

      {/* Only while the run can still take a message; a finished run gets the space back. */}
      {active && canChange && (
        <div className="fixed inset-x-0 bottom-0 z-20 px-3 pb-3 sm:px-6 md:left-56">
          <div className="mx-auto max-w-3xl">
            <ChatInput
              disabled={false}
              busy={actions.message.isPending}
              hint={status === "IDLE" ? "Reply to continue the thread…" : "Send a message to the agent…"}
              onSend={(text) => actions.message.mutateAsync(text).then(() => toast.success("Message sent"), (err: Error) => toast.error(err.message))}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function RunSkeleton() {
  return (
    <div className="space-y-5">
      <Skeleton className="h-5 w-64" />
      <Skeleton className="h-7 w-2/3" />
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="space-y-2">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-10 w-full" />
          ))}
        </div>
        <Skeleton className="h-96 w-full" />
      </div>
    </div>
  );
}
