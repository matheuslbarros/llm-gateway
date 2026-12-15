import type { IssueKind, IssuesReport } from "@llm-gateway/shared";
import Link from "next/link";
import { EmptyState, ErrorState } from "@/components/error-state";
import { IssueList } from "@/components/issue-list";
import { RangePicker, rangeFrom } from "@/components/page-nav";
import { ProjectHeader } from "@/components/project-header";
import { Card } from "@/components/ui/card";
import { api } from "@/lib/api";
import { ISSUE_LABELS } from "@/lib/issues";
import { load } from "@/lib/load";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

function isKind(value: string | undefined): value is IssueKind {
  return value !== undefined && value in ISSUE_LABELS;
}

/** One chip per kind with its count; picking one shows only that kind. */
function KindFilter({
  report,
  basePath,
  kind,
}: {
  report: IssuesReport;
  basePath: string;
  kind: IssueKind | undefined;
}) {
  const chip = "inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs";
  return (
    <nav aria-label="Issue kind" className="flex flex-wrap gap-1.5">
      <Link
        href={`${basePath}?days=${report.days}`}
        aria-current={kind === undefined ? "true" : undefined}
        className={cn(
          chip,
          kind === undefined
            ? "border-call/50 bg-raised text-ink"
            : "border-line text-muted hover:text-ink",
        )}
      >
        All <span className="font-mono tabular-nums">{report.issues.length}</span>
      </Link>
      {report.counts.map(({ kind: key, count }) => (
        <Link
          key={key}
          href={`${basePath}?days=${report.days}&kind=${key}`}
          aria-current={kind === key ? "true" : undefined}
          title={ISSUE_LABELS[key].meaning}
          className={cn(
            chip,
            kind === key ? "border-call/50 bg-raised text-ink" : "border-line hover:text-ink",
            count === 0 && kind !== key ? "text-faint" : "text-muted",
          )}
        >
          {ISSUE_LABELS[key].label}
          <span className="font-mono tabular-nums">{count}</span>
        </Link>
      ))}
    </nav>
  );
}

export default async function IssuesPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ days?: string; kind?: string }>;
}) {
  const { projectId } = await params;
  const query = await searchParams;
  const days = rangeFrom(query.days);
  const kind = isKind(query.kind) ? query.kind : undefined;
  const report = await load(() => api.getIssues(projectId, days));
  const basePath = `/projects/${projectId}/issues`;

  return (
    <div className="space-y-5">
      <ProjectHeader projectId={projectId} current="issues" live />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <RangePicker basePath={basePath} days={days} />
        <Link
          href={`/projects/${projectId}/settings`}
          className="text-xs text-faint hover:text-ink"
        >
          Change when these count as issues
        </Link>
      </div>
      {!report.ok ? (
        <ErrorState title="Can't load issues" message={report.message} />
      ) : (
        <>
          <KindFilter report={report.data} basePath={basePath} kind={kind} />
          <IssueBody report={report.data} kind={kind} />
        </>
      )}
    </div>
  );
}

function IssueBody({ report, kind }: { report: IssuesReport; kind: IssueKind | undefined }) {
  const issues = kind ? report.issues.filter((issue) => issue.kind === kind) : report.issues;
  if (issues.length === 0) {
    return (
      <EmptyState
        title={
          kind
            ? `No ${ISSUE_LABELS[kind].label.toLowerCase()} in this range`
            : "No issues in this range"
        }
      >
        {kind
          ? ISSUE_LABELS[kind].meaning
          : "Loops, error streaks, retries, cut-off answers and costly sessions show up here."}
      </EmptyState>
    );
  }
  return (
    <Card>
      <IssueList issues={issues} />
    </Card>
  );
}
