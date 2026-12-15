import type { StepEvent } from "@llm-gateway/shared";
import { Badge } from "@/components/ui/badge";
import { formatDateTime, formatDuration } from "@/lib/format";

/** One step the app reported through `/v1/events`, with the times and details it sent. */
export function StepEventView({ event }: { event: StepEvent }) {
  const attributes = Object.entries(event.attributes ?? {});
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="step">{event.kind === "tool" ? "tool report" : "app step"}</Badge>
        <span className="text-sm text-turn">{event.name}</span>
        {event.status === "error" ? <Badge tone="bad">failed</Badge> : null}
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
        <Field label="Run time" value={formatDuration(event.durationMs)} />
        <Field label="Started" value={formatDateTime(event.startedAt)} />
        {event.toolCallId ? <Field label="Tool call id" value={event.toolCallId} /> : null}
      </dl>
      {event.error ? (
        <section>
          <h3 className="mb-2 text-xs font-medium text-bad">Error the app reported</h3>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-lg border border-bad/40 bg-canvas p-3 font-mono text-[11px] text-muted">
            {event.error}
          </pre>
        </section>
      ) : null}
      {attributes.length > 0 ? (
        <section>
          <h3 className="mb-2 text-xs font-medium text-muted">Attributes</h3>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 rounded-lg border border-line bg-canvas p-3 font-mono text-[11px]">
            {attributes.map(([key, value]) => (
              <div key={key} className="contents">
                <dt className="text-faint">{key}</dt>
                <dd className="truncate text-muted">{String(value)}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
      {event.kind === "tool" ? (
        <p className="text-xs text-faint">
          No tool step has this tool call id yet. Once a call in this session asks for it, the
          report merges into that step.
        </p>
      ) : null}
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-[11px] uppercase tracking-wide text-faint">{label}</dt>
      <dd className="truncate font-mono text-[13px] text-ink">{value}</dd>
    </div>
  );
}
