import type { Issue } from "@llm-gateway/shared";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { formatAgo, oneLine } from "@/lib/format";
import { ISSUE_LABELS } from "@/lib/issues";

function issueHref(issue: Issue): string {
  const base = `/sessions/${encodeURIComponent(issue.sessionId)}`;
  return issue.callId ? `${base}?step=${encodeURIComponent(issue.callId)}` : base;
}

/** Severity as an icon and a word, so it never rests on color alone. */
export function SeverityBadge({ severity }: { severity: Issue["severity"] }) {
  return severity === "serious" ? (
    <Badge tone="bad">
      <span aria-hidden>▲</span>Serious
    </Badge>
  ) : (
    <Badge tone="warn">
      <span aria-hidden>●</span>Warning
    </Badge>
  );
}

/** Issues as rows: what happened, where, and a link to the call to open first. */
export function IssueList({
  issues,
  showSession = true,
  now,
}: {
  issues: readonly Issue[];
  showSession?: boolean;
  now?: number;
}) {
  return (
    <ul className="divide-y divide-line/70">
      {issues.map((issue) => (
        <li key={issue.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 px-4 py-3">
          <SeverityBadge severity={issue.severity} />
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="text-sm text-ink">
              <span className="font-medium">{ISSUE_LABELS[issue.kind].label}</span>
              <span className="text-muted"> · {issue.message}</span>
            </p>
            <p className="text-xs text-faint">
              {showSession ? (
                <>
                  <span className="text-muted">
                    {oneLine(issue.sessionTitle, 80) || "(no user message)"}
                  </span>
                  {" · "}
                </>
              ) : null}
              {issue.turn ? `Turn ${issue.turn} · ` : ""}
              {formatAgo(issue.at, now)}
            </p>
          </div>
          <Link
            href={issueHref(issue)}
            className="shrink-0 text-xs font-medium text-call hover:underline"
          >
            {issue.callId ? "Open call" : "Open session"}
          </Link>
        </li>
      ))}
    </ul>
  );
}
