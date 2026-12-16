"use client";
// Live run events over SSE. EventSource reconnects by itself after a dropped connection (the API
// sends `retry: 3000`); when the browser gives up (e.g. the API was down), we reconnect with backoff.
// The server ends the stream at a final status; we close it then, or EventSource would reconnect.
import { useEffect, useRef } from "react";
import type { RunEvent } from "@harness/shared";
import { streamUrl } from "@/lib/api";
import { TERMINAL } from "@/lib/run-live";

export type StreamState = "connecting" | "open" | "closed";

export function useRunStream(runId: string, enabled: boolean, onEvent: (e: RunEvent) => void, onState?: (s: StreamState) => void) {
  // Latest callbacks without reconnecting when they change.
  const handlers = useRef({ onEvent, onState });
  handlers.current = { onEvent, onState };

  useEffect(() => {
    if (!enabled) return;
    let es: EventSource | null = null;
    let done = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;

    const connect = () => {
      handlers.current.onState?.("connecting");
      es = new EventSource(streamUrl(runId));
      es.onopen = () => {
        attempt = 0;
        handlers.current.onState?.("open");
      };
      es.onmessage = (m) => {
        let e: RunEvent;
        try {
          e = JSON.parse(m.data as string) as RunEvent;
        } catch {
          return;
        }
        handlers.current.onEvent(e);
        if (e.type === "status" && TERMINAL.includes(e.status)) {
          done = true;
          es?.close();
          handlers.current.onState?.("closed");
        }
      };
      es.onerror = () => {
        if (done || es?.readyState !== EventSource.CLOSED) return; // still retrying on its own
        handlers.current.onState?.("connecting");
        retry = setTimeout(connect, Math.min(30_000, 1_000 * 2 ** attempt++));
      };
    };
    connect();
    return () => {
      done = true;
      clearTimeout(retry);
      es?.close();
    };
  }, [runId, enabled]);
}
