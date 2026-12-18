"use client";
// The desktop sandbox's screen, live (noVNC over the API's /runs/:id/vnc WebSocket). View-only while
// the agent works; "Take over" pauses the agent and gives you mouse and keyboard until "Hand back".
import type RFB from "@novnc/novnc";
import { Hand, Loader2, MonitorPlay, Undo2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useRunActions } from "@/hooks/queries";
import { API_URL } from "@/lib/api";
import { getToken } from "@/lib/session";

type Conn = "connecting" | "connected" | "closed";

export function LiveView({ runId, status }: { runId: string; status: string }) {
  const screen = useRef<HTMLDivElement>(null);
  const rfb = useRef<RFB | null>(null);
  const [conn, setConn] = useState<Conn>("connecting");
  const [attempt, setAttempt] = useState(0);
  const { takeOver, handBack } = useRunActions(runId);
  const takenOver = status === "TAKEN_OVER";
  const live = ["RUNNING", "WAITING_APPROVAL", "IDLE", "TAKEN_OVER"].includes(status);

  useEffect(() => {
    if (!live || !screen.current) return;
    let cancelled = false;
    setConn("connecting");
    // noVNC touches window on import: load it in the browser only.
    void import("@novnc/novnc").then(({ default: RFBClass }) => {
      if (cancelled || !screen.current) return;
      const url = `${API_URL.replace(/^http/, "ws")}/runs/${encodeURIComponent(runId)}/vnc`;
      // The JWT goes as a subprotocol: a browser WebSocket can't send an Authorization header.
      const client = new RFBClass(screen.current, url, { wsProtocols: ["binary", `auth.${getToken() ?? ""}`], shared: true });
      client.scaleViewport = true;
      client.background = "transparent";
      client.viewOnly = true;
      client.addEventListener("connect", () => setConn("connected"));
      client.addEventListener("disconnect", () => setConn("closed"));
      rfb.current = client;
    });
    return () => {
      cancelled = true;
      rfb.current?.disconnect();
      rfb.current = null;
    };
  }, [runId, live, attempt]);

  // Input only while you hold the desktop; otherwise a stray click can't fight the agent.
  useEffect(() => {
    if (!rfb.current) return;
    rfb.current.viewOnly = !takenOver;
    if (takenOver) rfb.current.focus();
  }, [takenOver, conn]);

  const act = (m: typeof takeOver, done: string) => m.mutate(undefined, { onSuccess: () => toast.success(done), onError: (err) => toast.error(err.message) });

  if (!live) return <p className="py-10 text-center text-muted-foreground">The desktop is gone: the run has finished.</p>;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
          <MonitorPlay className="size-3.5" />
          {conn === "connected"
            ? takenOver
              ? "You have the desktop. The agent is waiting."
              : "Watching the agent's screen (view only)."
            : conn === "connecting"
              ? "Connecting to the desktop…"
              : "Not connected. The desktop may be paused (idle thread) or still starting."}
        </p>
        <div className="flex gap-2">
          {conn === "closed" && (
            <Button type="button" size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>
              Reconnect
            </Button>
          )}
          {takenOver ? (
            <Button type="button" size="sm" onClick={() => act(handBack, "Handed back: the agent continues")} disabled={handBack.isPending}>
              {handBack.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Undo2 className="size-3.5" />}
              Hand back
            </Button>
          ) : (
            <Button type="button" size="sm" variant="outline" onClick={() => act(takeOver, "Taking over: the agent pauses at its next step")} disabled={takeOver.isPending || status === "IDLE"}>
              {takeOver.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Hand className="size-3.5" />}
              Take over
            </Button>
          )}
        </div>
      </div>
      <div
        ref={screen}
        aria-label="Live desktop"
        className={`aspect-[16/10] w-full overflow-hidden rounded-md bg-muted ${takenOver ? "ring-2 ring-primary" : ""}`}
      />
    </div>
  );
}
