import type { ToolStep } from "@llm-gateway/shared";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { formatDuration, prettyJson } from "@/lib/format";

/** One tool run, pieced together from the call that asked for it and the call that sent its result. */
export function ToolStepView({ step, basePath }: { step: ToolStep; basePath: string }) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="tool">tool</Badge>
        <span className="font-mono text-sm text-tool">{step.name}</span>
        {step.looksLikeError ? (
          <Badge tone="bad">{step.timing === "exact" ? "failed" : "looks like an error"}</Badge>
        ) : null}
        {step.timing === "exact" ? <Badge tone="good">timed by the app</Badge> : null}
        {step.resolvedByCallId ? null : <Badge tone="warn">no result yet</Badge>}
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
        <div>
          <dt className="text-[11px] uppercase tracking-wide text-faint">
            {step.timing === "exact" ? "Run time" : "Time between calls"}
          </dt>
          <dd className="font-mono text-[13px] text-ink">{formatDuration(step.durationMs)}</dd>
        </div>
        <div>
          <dt className="text-[11px] uppercase tracking-wide text-faint">Tool call id</dt>
          <dd className="truncate font-mono text-[13px] text-ink">{step.toolCallId}</dd>
        </div>
        <div>
          <dt className="text-[11px] uppercase tracking-wide text-faint">Asked for by</dt>
          <dd>
            <Link
              className="font-mono text-[13px] text-call hover:underline"
              href={`${basePath}?step=${step.requestedByCallId}`}
              scroll={false}
            >
              {step.requestedByCallId}
            </Link>
          </dd>
        </div>
        <div>
          <dt className="text-[11px] uppercase tracking-wide text-faint">Result sent in</dt>
          <dd>
            {step.resolvedByCallId ? (
              <Link
                className="font-mono text-[13px] text-call hover:underline"
                href={`${basePath}?step=${step.resolvedByCallId}`}
                scroll={false}
              >
                {step.resolvedByCallId}
              </Link>
            ) : (
              <span className="text-[13px] text-faint">not yet</span>
            )}
          </dd>
        </div>
      </dl>
      {step.reportedError ? (
        <section>
          <h3 className="mb-2 text-xs font-medium text-bad">Error the app reported</h3>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-lg border border-bad/40 bg-canvas p-3 font-mono text-[11px] text-muted">
            {step.reportedError}
          </pre>
        </section>
      ) : null}
      <section>
        <h3 className="mb-2 text-xs font-medium text-muted">Arguments</h3>
        <pre className="max-h-72 overflow-auto rounded-lg border border-line bg-canvas p-3 font-mono text-[11px] text-muted">
          {prettyJson(step.arguments)}
        </pre>
      </section>
      <section>
        <h3 className="mb-2 text-xs font-medium text-muted">Result</h3>
        <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-canvas p-3 font-mono text-[11px] text-muted">
          {step.result ?? "The next call hasn't carried a result for this step."}
        </pre>
      </section>
      <p className="text-xs text-faint">
        {step.timing === "exact"
          ? "The app reported this tool run's start and end, so the time is the tool's own."
          : "The gateway never sees the tool run. Its time is the gap between the two calls, so it also includes anything else the app did in between, like waiting for your approval. The app can send exact times to /v1/events."}
      </p>
    </div>
  );
}
