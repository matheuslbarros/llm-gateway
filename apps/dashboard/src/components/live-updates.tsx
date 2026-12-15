"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

type LiveState = "connecting" | "live" | "reconnecting" | "paused";

const LIVE_EVENTS = [
  "call.started",
  "call.recorded",
  "step.recorded",
  "alert.raised",
  "reset",
] as const;

/** Waits this long after an event before reloading, so a burst of calls reloads once. */
const REFRESH_DELAY_MS = 400;

const LABELS: Record<LiveState, string> = {
  connecting: "Connecting",
  live: "Live",
  reconnecting: "Reconnecting",
  paused: "Paused",
};

/**
 * Keeps the page's data current while calls come in, by listening to the gateway's live
 * stream and reloading the server-rendered data when a call starts or is recorded.
 */
export function LiveUpdates({ projectId, sessionId }: { projectId?: string; sessionId?: string }) {
  const router = useRouter();
  const [paused, setPaused] = useState(false);
  const [state, setState] = useState<LiveState>("connecting");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const routerRef = useRef(router);
  routerRef.current = router;

  useEffect(() => {
    if (paused) {
      setState("paused");
      return;
    }
    const query = new URLSearchParams();
    if (projectId) query.set("projectId", projectId);
    if (sessionId) query.set("sessionId", sessionId);
    const source = new EventSource(`/api/live?${query}`);
    setState("connecting");

    const scheduleRefresh = () => {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => routerRef.current.refresh(), REFRESH_DELAY_MS);
    };
    source.onopen = () => setState("live");
    source.onerror = () => setState("reconnecting");
    for (const type of LIVE_EVENTS) source.addEventListener(type, scheduleRefresh);

    return () => {
      clearTimeout(timer.current);
      source.close();
    };
  }, [paused, projectId, sessionId]);

  const on = state === "live";
  return (
    <button
      type="button"
      onClick={() => setPaused((value) => !value)}
      title={paused ? "Follow new calls as they arrive" : "Stop following new calls"}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors",
        on
          ? "border-good/40 bg-good/10 text-good"
          : "border-line bg-panel text-muted hover:text-ink",
      )}
      aria-pressed={!paused}
    >
      <span
        className={cn(
          "size-1.5 rounded-full",
          on ? "animate-pulse bg-good" : state === "reconnecting" ? "bg-warn" : "bg-faint",
        )}
      />
      <span aria-live="polite">{LABELS[state]}</span>
    </button>
  );
}
