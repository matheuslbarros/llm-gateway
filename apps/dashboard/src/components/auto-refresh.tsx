"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

/** Reloads the page's data every few seconds while switched on, to follow a running agent. */
export function AutoRefresh({ intervalMs = 4000 }: { intervalMs?: number }) {
  const router = useRouter();
  const [on, setOn] = useState(false);

  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => router.refresh(), intervalMs);
    return () => clearInterval(timer);
  }, [on, intervalMs, router]);

  return (
    <button
      type="button"
      onClick={() => setOn((value) => !value)}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors",
        on
          ? "border-good/40 bg-good/10 text-good"
          : "border-line bg-panel text-muted hover:text-ink",
      )}
      aria-pressed={on}
    >
      <span className={cn("size-1.5 rounded-full", on ? "animate-pulse bg-good" : "bg-faint")} />
      {on ? "Live" : "Follow live"}
    </button>
  );
}
