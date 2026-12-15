import Link from "next/link";
import { cn } from "@/lib/utils";

export type ProjectTab = "sessions" | "overview" | "issues" | "settings";

/** The project's screens, as tabs under its name. */
export function ProjectTabs({ projectId, current }: { projectId: string; current: ProjectTab }) {
  const tabs = [
    { key: "sessions", label: "Sessions", href: `/projects/${projectId}` },
    { key: "overview", label: "Overview", href: `/projects/${projectId}/overview` },
    { key: "issues", label: "Issues", href: `/projects/${projectId}/issues` },
    { key: "settings", label: "Settings", href: `/projects/${projectId}/settings` },
  ] as const;
  return (
    <nav aria-label="Project" className="flex gap-1 border-b border-line">
      {tabs.map((tab) => (
        <Link
          key={tab.key}
          href={tab.href}
          aria-current={tab.key === current ? "page" : undefined}
          className={cn(
            "-mb-px border-b-2 px-3 py-2 text-sm",
            tab.key === current
              ? "border-call font-medium text-ink"
              : "border-transparent text-muted hover:text-ink",
          )}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}

export const RANGE_PRESETS = [1, 7, 30, 90] as const;

export function rangeFrom(value: string | undefined, fallback = 7): number {
  const days = Number(value);
  return (RANGE_PRESETS as readonly number[]).includes(days) ? days : fallback;
}

function rangeLabel(days: number): string {
  return days === 1 ? "Today" : `Last ${days} days`;
}

/** Date range presets. Every number on the page below follows the range picked here. */
export function RangePicker({ basePath, days }: { basePath: string; days: number }) {
  return (
    <nav
      aria-label="Date range"
      className="flex gap-1 rounded-lg border border-line bg-panel p-0.5"
    >
      {RANGE_PRESETS.map((preset) => (
        <Link
          key={preset}
          href={`${basePath}?days=${preset}`}
          aria-current={preset === days ? "true" : undefined}
          className={cn(
            "rounded-md px-2.5 py-1 text-xs",
            preset === days ? "bg-raised font-medium text-ink" : "text-muted hover:text-ink",
          )}
        >
          {rangeLabel(preset)}
        </Link>
      ))}
    </nav>
  );
}

/** A thin bar for a share of a whole, beside the figures that give its value. */
export function ShareBar({ part, whole, label }: { part: number; whole: number; label: string }) {
  const share = whole > 0 ? Math.min(1, part / whole) : 0;
  return (
    <div
      role="img"
      aria-label={label}
      className="h-1.5 w-24 overflow-hidden rounded-full bg-[color-mix(in_oklch,var(--color-series-1)_22%,transparent)]"
    >
      <div className="h-full rounded-full bg-series-1" style={{ width: `${share * 100}%` }} />
    </div>
  );
}
