import type { SessionDetail, ToolStep } from "@llm-gateway/shared";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CallView } from "@/components/call-view";
import { ErrorState } from "@/components/error-state";
import { IssueList } from "@/components/issue-list";
import { LiveUpdates } from "@/components/live-updates";
import { Stat } from "@/components/stat";
import { StepEventView } from "@/components/step-event-view";
import { Timeline } from "@/components/timeline";
import { ToolStepView } from "@/components/tool-step-view";
import { Badge } from "@/components/ui/badge";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { api } from "@/lib/api";
import { formatCost, formatDuration, formatPercent, formatTokens, oneLine } from "@/lib/format";
import { load } from "@/lib/load";
import { buildTimeline } from "@/lib/timeline";

export const dynamic = "force-dynamic";

export default async function SessionPage({
  params,
  searchParams,
}: {
  params: Promise<{ sessionId: string }>;
  searchParams: Promise<{ step?: string }>;
}) {
  const { sessionId } = await params;
  const { step } = await searchParams;
  const loaded = await load(() => api.getSession(sessionId));
  if (!loaded.ok && loaded.status === 404) notFound();
  if (!loaded.ok) return <ErrorState title="Can't load this session" message={loaded.message} />;

  const detail = loaded.data;
  const { session } = detail;
  const selectedId = step ?? detail.calls[0]?.id;
  const basePath = `/sessions/${sessionId}`;
  const timeline = buildTimeline(detail);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs text-faint">
            <Link href="/" className="hover:text-ink">
              Projects
            </Link>{" "}
            /{" "}
            <Link href={`/projects/${session.projectId}`} className="hover:text-ink">
              Sessions
            </Link>{" "}
            /
          </p>
          <h1 className="truncate text-xl font-semibold tracking-tight">
            {oneLine(session.title, 120) || "(no user message)"}
          </h1>
          <p className="mt-1 flex items-center gap-2 font-mono text-[11px] text-faint">
            <Badge>{session.source.replace("_", " ")}</Badge>
            {session.id} · {session.models.join(", ")}
          </p>
        </div>
        <LiveUpdates sessionId={session.id} />
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-8">
        <Stat
          label="Cost"
          value={formatCost(session.costUsd)}
          {...(session.unpricedCallCount > 0
            ? { hint: `${session.unpricedCallCount} calls have no price`, tone: "warn" as const }
            : {})}
        />
        <Stat label="Calls" value={String(session.callCount)} />
        <Stat label="Turns" value={String(session.turnCount)} />
        <Stat label="Tool steps" value={String(session.toolStepCount)} />
        <Stat
          label="Errors"
          value={String(session.errorCount)}
          {...(session.errorCount > 0 ? { tone: "bad" as const } : {})}
        />
        <Stat label="Input tokens" value={formatTokens(session.inputTokens)} />
        <Stat
          label="Cached"
          value={formatPercent(session.cachedInputTokens, session.inputTokens)}
          hint={`${formatTokens(session.cachedInputTokens)} tokens`}
        />
        <Stat label="Wall time" value={formatDuration(timeline.durationMs)} />
      </div>

      <ToolSummary steps={detail.toolSteps} />

      {detail.issues.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>
              {detail.issues.length === 1 ? "1 issue" : `${detail.issues.length} issues`} in this
              session
            </CardTitle>
          </CardHeader>
          <IssueList issues={detail.issues} showSession={false} />
        </Card>
      ) : null}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <Card className="overflow-hidden">
          <CardHeader>
            <CardTitle>Timeline</CardTitle>
            <Legend />
          </CardHeader>
          <Timeline detail={detail} basePath={basePath} {...(selectedId ? { selectedId } : {})} />
        </Card>
        <Card className="h-fit p-4 xl:sticky xl:top-16 xl:max-h-[calc(100vh-5rem)] xl:overflow-auto">
          <DetailPane detail={detail} selectedId={selectedId} basePath={basePath} />
        </Card>
      </div>
    </div>
  );
}

async function DetailPane({
  detail,
  selectedId,
  basePath,
}: {
  detail: SessionDetail;
  selectedId: string | undefined;
  basePath: string;
}) {
  if (!selectedId) return <p className="text-sm text-muted">Pick a row to see it here.</p>;
  const toolStep = detail.toolSteps.find((s) => s.id === selectedId);
  if (toolStep) return <ToolStepView step={toolStep} basePath={basePath} />;
  const event = detail.events.find((e) => e.id === selectedId);
  if (event) return <StepEventView event={event} />;
  const call = await load(() => api.getCall(selectedId));
  if (!call.ok) return <ErrorState title="Can't load this call" message={call.message} />;
  return <CallView call={call.data} />;
}

function ToolSummary({ steps }: { steps: readonly ToolStep[] }) {
  if (steps.length === 0) return null;
  const byName = new Map<string, { count: number; errors: number; totalMs: number }>();
  for (const step of steps) {
    const entry = byName.get(step.name) ?? { count: 0, errors: 0, totalMs: 0 };
    entry.count += 1;
    entry.errors += step.looksLikeError ? 1 : 0;
    entry.totalMs += step.durationMs ?? 0;
    byName.set(step.name, entry);
  }
  const sorted = [...byName.entries()].sort(([, a], [, b]) => b.count - a.count);
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="text-faint">Tools</span>
      {sorted.map(([name, entry]) => (
        <span
          key={name}
          className="inline-flex items-center gap-1.5 rounded-md border border-line bg-panel px-2 py-1 font-mono"
          title={`${formatDuration(entry.totalMs)} in total`}
        >
          <span className="text-tool">{name}</span>
          <span className="text-muted">×{entry.count}</span>
          {entry.errors > 0 ? <span className="text-bad">{entry.errors} err</span> : null}
        </span>
      ))}
    </div>
  );
}

function Legend() {
  const items = [
    ["bg-call", "call"],
    ["bg-tool/80", "tool step"],
    ["bg-turn/70", "app step"],
    ["bg-warn", "cut off or aborted"],
    ["bg-bad", "error"],
  ] as const;
  return (
    <div className="flex items-center gap-3 text-[11px] text-faint">
      {items.map(([color, label]) => (
        <span key={label} className="inline-flex items-center gap-1">
          <span className={`h-2 w-3 rounded-sm ${color}`} />
          {label}
        </span>
      ))}
    </div>
  );
}
