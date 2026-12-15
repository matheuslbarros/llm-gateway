import type { SessionDetail } from "@llm-gateway/shared";
import { Bot, MessageSquare, Workflow, Wrench } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { formatCost, formatDuration, formatTokens, oneLine } from "@/lib/format";
import { buildTimeline, callTone, retryLabel, type TimelineRow } from "@/lib/timeline";
import { cn } from "@/lib/utils";

const TICKS = [0, 25, 50, 75, 100];

/**
 * The session as a waterfall: one row per call and per tool step, grouped by turn, with each bar
 * placed on the session's own clock. Clicking a row opens it in the detail pane.
 */
export function Timeline({
  detail,
  selectedId,
  basePath,
}: {
  detail: SessionDetail;
  selectedId?: string;
  basePath: string;
}) {
  const timeline = buildTimeline(detail);
  if (timeline.rows.length === 0) {
    return <p className="px-4 py-6 text-sm text-muted">This session has no calls yet.</p>;
  }
  return (
    <div className="text-sm">
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] border-b border-line text-[11px] text-faint">
        <div className="px-4 py-2 font-medium uppercase tracking-wide">Step</div>
        <div className="relative mr-4 h-full">
          {TICKS.map((tick) => (
            <span
              key={tick}
              className="absolute top-2 -translate-x-1/2 font-mono tabular-nums first:translate-x-0 last:-translate-x-full"
              style={{ left: `${tick}%` }}
            >
              {formatDuration((timeline.durationMs * tick) / 100)}
            </span>
          ))}
        </div>
      </div>
      <ol aria-label="Session timeline">
        {timeline.rows.map((row) => (
          <TimelineRowView
            key={row.key}
            row={row}
            selected={row.key === selectedId}
            href={`${basePath}?step=${encodeURIComponent(row.key)}`}
          />
        ))}
      </ol>
    </div>
  );
}

function TimelineRowView({
  row,
  selected,
  href,
}: {
  row: TimelineRow;
  selected: boolean;
  href: string;
}) {
  if (row.kind === "turn") {
    return (
      <li className="flex items-center gap-2 border-b border-line/70 bg-turn/[0.06] px-4 py-2">
        <MessageSquare className="size-3.5 shrink-0 text-turn" aria-hidden />
        <span className="text-xs font-semibold text-turn">Turn {row.turn}</span>
        <span className="truncate text-xs text-muted">
          {oneLine(row.text, 140) || "(no user text)"}
        </span>
      </li>
    );
  }
  return (
    <li>
      <Link
        href={href}
        scroll={false}
        aria-current={selected ? "true" : undefined}
        className={cn(
          "grid grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] items-center border-b border-line/60 transition-colors hover:bg-raised/60",
          selected && "bg-raised shadow-[inset_2px_0_0_var(--color-call)]",
        )}
      >
        {row.kind === "call" ? (
          <CallLabel row={row} />
        ) : row.kind === "tool" ? (
          <ToolLabel row={row} />
        ) : (
          <EventLabel row={row} />
        )}
        <div className="relative mr-4 h-5">
          <div className="absolute inset-y-[9px] w-full rounded bg-line/40" />
          <div
            data-testid="bar"
            className={cn("absolute inset-y-1 rounded-sm", barClass(row))}
            style={{ left: `${row.offset}%`, width: `${row.width}%` }}
          />
        </div>
      </Link>
    </li>
  );
}

function barClass(row: Exclude<TimelineRow, { kind: "turn" }>): string {
  if (row.kind === "event") return row.event.status === "error" ? "bg-bad/80" : "bg-turn/70";
  if (row.kind === "tool") {
    if (!row.step.resolvedByCallId) return "border border-dashed border-tool/70 bg-transparent";
    return row.step.looksLikeError ? "bg-bad/80" : "bg-tool/80";
  }
  const tone = callTone(row.call);
  return tone === "error" ? "bg-bad" : tone === "warning" ? "bg-warn" : "bg-call";
}

function CallLabel({ row }: { row: Extract<TimelineRow, { kind: "call" }> }) {
  const { call } = row;
  const tone = callTone(call);
  const retries = retryLabel(call);
  return (
    <div className="flex min-w-0 items-center gap-2 px-4 py-2">
      <Bot className="size-3.5 shrink-0 text-call" aria-hidden />
      <span className="truncate font-medium text-ink">{call.model || call.requestedModel}</span>
      {tone === "error" ? <Badge tone="bad">{call.httpStatus} error</Badge> : null}
      {call.status === "aborted" ? <Badge tone="warn">aborted</Badge> : null}
      {retries ? <Badge tone="warn">{retries}</Badge> : null}
      {tone === "warning" && call.status === "ok" ? (
        <Badge tone="warn">{call.finishReason}</Badge>
      ) : null}
      <span className="ml-auto flex shrink-0 items-center gap-3 font-mono text-[11px] tabular-nums text-faint">
        {call.usage ? (
          <span title="input → output tokens">
            {formatTokens(call.usage.inputTokens)} → {formatTokens(call.usage.outputTokens)}
          </span>
        ) : null}
        {call.costUsd !== undefined ? <span>{formatCost(call.costUsd)}</span> : null}
        <span className="w-14 text-right text-muted">{formatDuration(call.latencyMs)}</span>
      </span>
    </div>
  );
}

function ToolLabel({ row }: { row: Extract<TimelineRow, { kind: "tool" }> }) {
  const { step } = row;
  return (
    <div className="flex min-w-0 items-center gap-2 py-2 pr-4 pl-9">
      <Wrench
        className={cn("size-3.5 shrink-0", step.looksLikeError ? "text-bad" : "text-tool")}
        aria-hidden
      />
      <span
        className={cn(
          "shrink-0 font-mono text-[13px]",
          step.looksLikeError ? "text-bad" : "text-tool",
        )}
      >
        {step.name}
      </span>
      <span className="truncate font-mono text-[11px] text-faint">
        {oneLine(step.arguments, 80)}
      </span>
      <span className="ml-auto shrink-0 font-mono text-[11px] tabular-nums text-muted">
        {step.timing === "exact"
          ? formatDuration(step.durationMs)
          : step.resolvedByCallId
            ? `≈ ${formatDuration(step.durationMs)}`
            : "no result yet"}
      </span>
    </div>
  );
}

function EventLabel({ row }: { row: Extract<TimelineRow, { kind: "event" }> }) {
  const { event } = row;
  const failed = event.status === "error";
  return (
    <div className="flex min-w-0 items-center gap-2 py-2 pr-4 pl-9">
      <Workflow
        className={cn("size-3.5 shrink-0", failed ? "text-bad" : "text-turn")}
        aria-hidden
      />
      <span className={cn("truncate text-[13px]", failed ? "text-bad" : "text-turn")}>
        {event.name}
      </span>
      {failed ? <Badge tone="bad">error</Badge> : null}
      <span className="ml-auto shrink-0 font-mono text-[11px] tabular-nums text-muted">
        {formatDuration(event.durationMs)}
      </span>
    </div>
  );
}
