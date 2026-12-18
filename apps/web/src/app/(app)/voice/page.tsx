"use client";
// Voice front end (feature 24): say (or type) what an agent should do, ask what's waiting, approve by voice.
// The API does the understanding (rules, no LLM) and answers with a sentence the browser reads out.
import { Check, Loader2, Mic, MicOff, Send, ShieldCheck, Volume2, VolumeX, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { VoiceKeys } from "@/components/voice/voice-keys";
import { useSpeechRecognition, useSpeechSynthesis } from "@/hooks/use-speech";
import { usePendingApprovals, useVoiceActions } from "@/hooks/voice";
import { timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";

type Turn = { id: number; said: string; reply: string; ok: boolean; runId?: string };
const SPEAK_KEY = "harness.voice.speak";
const EXAMPLES = ["What's pending?", "Approve", "Deny number two", "Start a run to summarize the README in the repo"];

export default function VoicePage() {
  const { command, decide } = useVoiceActions();
  const pending = usePendingApprovals();
  const tts = useSpeechSynthesis();
  const [speakReplies, setSpeakReplies] = useState(true);
  const [text, setText] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const nextId = useRef(1);

  useEffect(() => setSpeakReplies(localStorage.getItem(SPEAK_KEY) !== "0"), []);
  const toggleSpeak = () => {
    const v = !speakReplies;
    setSpeakReplies(v);
    localStorage.setItem(SPEAK_KEY, v ? "1" : "0");
    if (!v) tts.cancel();
  };

  const answer = (said: string, reply: string, ok: boolean, runId?: string) => {
    setTurns((t) => [{ id: nextId.current++, said, reply, ok, ...(runId ? { runId } : {}) }, ...t].slice(0, 20));
    if (speakReplies) tts.speak(reply);
  };
  const send = (said: string) => {
    const t = said.trim();
    if (!t || command.isPending) return;
    command.mutate(t, {
      onSuccess: (r) => answer(t, r.speech, true, r.runId),
      // Refusals (which approval? nothing waiting? not allowed?) come back as spoken sentences too.
      onError: (err) => answer(t, err.message, false),
    });
    setText("");
  };
  const mic = useSpeechRecognition(send);

  const decideOne = (approvalId: string, approved: boolean) =>
    decide.mutate(
      { approvalId, approved },
      { onSuccess: (r) => answer(approved ? "Approve (button)" : "Deny (button)", r.speech, true), onError: (err) => toast.error(err.message) },
    );

  return (
    <>
      <PageHeader
        title="Voice"
        description="Talk to your agents: start a run, hear what's waiting, approve or deny."
        actions={
          tts.supported && (
            <Button variant="outline" size="sm" onClick={toggleSpeak} aria-pressed={speakReplies}>
              {speakReplies ? <Volume2 /> : <VolumeX />} {speakReplies ? "Replies spoken" : "Replies muted"}
            </Button>
          )
        }
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <div className="space-y-4">
          <section className="surface flex flex-col items-center gap-4 p-5 text-center sm:p-8" aria-label="Talk">
            {mic.supported ? (
              <>
                <button
                  type="button"
                  onClick={mic.listening ? mic.stop : mic.start}
                  disabled={command.isPending}
                  aria-pressed={mic.listening}
                  aria-label={mic.listening ? "Stop listening" : "Start listening"}
                  className={cn(
                    "relative grid size-20 place-items-center rounded-full bg-primary text-primary-foreground shadow-md transition-transform duration-150 hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-60",
                    mic.listening && "bg-destructive text-destructive-foreground",
                  )}
                >
                  {mic.listening && <span className="absolute inset-0 animate-ping rounded-full bg-destructive/40 motion-reduce:hidden" aria-hidden />}
                  {command.isPending ? <Loader2 className="size-8 animate-spin" /> : mic.listening ? <MicOff className="size-8" /> : <Mic className="size-8" />}
                </button>
                <p className="min-h-6 text-muted-foreground" aria-live="polite">
                  {mic.listening ? mic.interim || "Listening…" : command.isPending ? "Working on it…" : "Tap the mic and speak, or type below."}
                </p>
                {mic.error && <p className="text-sm text-destructive">{mic.error}</p>}
              </>
            ) : (
              <p className="text-sm text-muted-foreground">
                This browser has no speech recognition (Chrome, Edge and Safari do). Type your commands instead{tts.supported ? "; replies are still read out." : "."}
              </p>
            )}

            <form
              className="flex w-full max-w-xl gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                send(text);
              }}
            >
              <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Start a run to…, what's pending?, approve" aria-label="Command" maxLength={2000} />
              <Button type="submit" disabled={!text.trim() || command.isPending} aria-label="Send command">
                <Send />
              </Button>
            </form>
            <div className="flex flex-wrap justify-center gap-1.5">
              {EXAMPLES.map((ex) => (
                <button key={ex} type="button" onClick={() => setText(ex)} className="rounded-full border px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
                  {ex}
                </button>
              ))}
            </div>
          </section>

          <section className="surface p-4 sm:p-5" aria-labelledby="voice-log">
            <h2 id="voice-log" className="mb-3 font-semibold">
              Conversation
            </h2>
            {!turns.length ? (
              <p className="text-sm text-muted-foreground">Nothing said yet. Replies show here and are read out.</p>
            ) : (
              <ol className="space-y-3">
                {turns.map((t) => (
                  <li key={t.id} className="animate-in-up space-y-1 text-sm">
                    <p className="font-medium">“{t.said}”</p>
                    <p className={cn("text-muted-foreground", !t.ok && "text-amber-700 dark:text-amber-400")}>
                      {t.reply}
                      {t.runId && (
                        <>
                          {" "}
                          <Link href={`/runs/${t.runId}`} className="text-primary underline-offset-4 hover:underline">
                            Open run
                          </Link>
                        </>
                      )}
                    </p>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>

        <div className="space-y-4">
          <section className="surface p-4 sm:p-5" aria-labelledby="voice-pending">
            <h2 id="voice-pending" className="mb-3 flex items-center gap-2 font-semibold">
              <ShieldCheck className="size-4 text-primary" /> Waiting for approval
            </h2>
            {pending.isLoading ? (
              <Skeleton className="h-16 w-full" />
            ) : pending.error ? (
              <p className="text-sm text-destructive">Couldn&apos;t load approvals: {pending.error.message}</p>
            ) : !pending.data?.canApprove ? (
              <p className="text-sm text-muted-foreground">You need the approver role in this workspace to answer approvals.</p>
            ) : !pending.data.items.length ? (
              <p className="text-sm text-muted-foreground">Nothing is waiting. When a run asks before a risky step, it shows here: say “approve” or “deny”.</p>
            ) : (
              <ul className="space-y-2">
                {pending.data.items.map((p) => (
                  <li key={p.approvalId} className="rounded-md border p-3 text-sm">
                    <div className="flex items-start gap-2">
                      <span className="grid size-6 shrink-0 place-items-center rounded-full bg-accent text-xs font-semibold text-primary">{p.n}</span>
                      <div className="min-w-0 flex-1">
                        <p className="font-medium">{p.tool.replaceAll("_", " ")}</p>
                        <Link href={`/runs/${p.runId}`} className="block truncate text-xs text-muted-foreground hover:text-foreground">
                          {p.task}
                        </Link>
                        <p className="text-xs text-muted-foreground">{timeAgo(p.requestedAt)}</p>
                      </div>
                    </div>
                    <div className="mt-2 flex gap-2">
                      <Button size="sm" className="flex-1" disabled={decide.isPending} onClick={() => decideOne(p.approvalId, true)}>
                        <Check /> Approve
                      </Button>
                      <Button size="sm" variant="outline" className="flex-1" disabled={decide.isPending} onClick={() => decideOne(p.approvalId, false)}>
                        <X /> Deny
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <VoiceKeys />
        </div>
      </div>
    </>
  );
}
