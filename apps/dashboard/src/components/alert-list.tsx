import type { Alert } from "@llm-gateway/shared";
import Link from "next/link";
import { markAlertReadAction } from "@/app/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatAgo, oneLine } from "@/lib/format";
import { ISSUE_LABELS } from "@/lib/issues";

/** What raised the alert, as an icon and words, so it never rests on color alone. */
export function AlertKindBadge({ alert }: { alert: Alert }) {
  if (alert.kind === "serious_issue") {
    return (
      <Badge tone="bad">
        <span aria-hidden>▲</span>
        {alert.issueKind ? ISSUE_LABELS[alert.issueKind].label : "Serious issue"}
      </Badge>
    );
  }
  return (
    <Badge tone="warn">
      <span aria-hidden>$</span>
      {alert.kind === "daily_cost" ? "Daily cost" : "Session cost"}
    </Badge>
  );
}

export function alertHref(alert: Alert): string | undefined {
  if (alert.kind === "daily_cost")
    return `/projects/${encodeURIComponent(alert.projectId)}/overview?days=1`;
  if (!alert.sessionId) return undefined;
  const base = `/sessions/${encodeURIComponent(alert.sessionId)}`;
  return alert.callId ? `${base}?step=${encodeURIComponent(alert.callId)}` : base;
}

/** Alerts as rows, unread ones marked, each with a link to where to look and a read button. */
export function AlertList({
  alerts,
  projectNames,
  now,
}: {
  alerts: readonly Alert[];
  projectNames: ReadonlyMap<string, string>;
  now?: number;
}) {
  return (
    <ul className="divide-y divide-line/70">
      {alerts.map((alert) => {
        const href = alertHref(alert);
        return (
          <li
            key={alert.id}
            className="flex flex-wrap items-start gap-x-3 gap-y-1 px-4 py-3"
            data-unread={alert.readAt ? undefined : "true"}
          >
            <span className="mt-1.5 w-2 shrink-0">
              {alert.readAt ? null : (
                <span className="block size-2 rounded-full bg-call" title="Unread" />
              )}
            </span>
            <AlertKindBadge alert={alert} />
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className={alert.readAt ? "text-sm text-muted" : "text-sm text-ink"}>
                {alert.message}
              </p>
              <p className="text-xs text-faint">
                <span className="text-muted">
                  {projectNames.get(alert.projectId) ?? alert.projectId}
                </span>
                {alert.sessionTitle ? ` · ${oneLine(alert.sessionTitle, 80)}` : ""}
                {" · "}
                {formatAgo(alert.at, now)}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-3">
              {href ? (
                <Link href={href} className="text-xs font-medium text-call hover:underline">
                  {alert.kind === "daily_cost"
                    ? "Open overview"
                    : alert.callId
                      ? "Open call"
                      : "Open session"}
                </Link>
              ) : null}
              {alert.readAt ? null : (
                <form action={markAlertReadAction.bind(null, alert.id)}>
                  <Button type="submit" variant="ghost" size="sm">
                    Mark read
                  </Button>
                </form>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
