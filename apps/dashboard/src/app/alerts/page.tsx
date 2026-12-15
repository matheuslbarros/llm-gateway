import Link from "next/link";
import { markAllAlertsReadAction } from "@/app/actions";
import { AlertList } from "@/components/alert-list";
import { EmptyState, ErrorState } from "@/components/error-state";
import { LiveUpdates } from "@/components/live-updates";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { api } from "@/lib/api";
import { load } from "@/lib/load";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

export default async function AlertsPage({
  searchParams,
}: {
  searchParams: Promise<{ unread?: string }>;
}) {
  const unreadOnly = (await searchParams).unread === "1";
  const [alerts, projects] = await Promise.all([
    load(() => api.listAlerts({ unreadOnly })),
    load(api.listProjects),
  ]);
  const projectNames = new Map(projects.ok ? projects.data.map((p) => [p.id, p.name]) : []);
  const views = [
    { label: "All", href: "/alerts", current: !unreadOnly },
    { label: "Unread", href: "/alerts?unread=1", current: unreadOnly },
  ];
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Alerts</h1>
          <p className="text-sm text-muted">
            Cost limits and serious issues, from the rules on each project's Settings tab.
          </p>
        </div>
        <LiveUpdates />
      </div>
      {!alerts.ok ? (
        <ErrorState title="Can't load alerts" message={alerts.message} />
      ) : (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-2.5">
            <nav aria-label="Which alerts" className="flex gap-1">
              {views.map((view) => (
                <Link
                  key={view.label}
                  href={view.href}
                  aria-current={view.current ? "page" : undefined}
                  className={cn(
                    "rounded-md px-2.5 py-1 text-xs",
                    view.current ? "bg-raised font-medium text-ink" : "text-muted hover:text-ink",
                  )}
                >
                  {view.label}
                </Link>
              ))}
            </nav>
            {alerts.data.unread > 0 ? (
              <form action={markAllAlertsReadAction.bind(null, undefined)}>
                <Button type="submit" variant="outline" size="sm">
                  Mark all {alerts.data.unread} read
                </Button>
              </form>
            ) : null}
          </div>
          {alerts.data.alerts.length === 0 ? (
            <div className="p-4">
              <EmptyState title={unreadOnly ? "No unread alerts" : "No alerts yet"}>
                Serious issues raise an alert by default. Cost limits and a webhook are set on a
                project's Settings tab.
              </EmptyState>
            </div>
          ) : (
            <AlertList alerts={alerts.data.alerts} projectNames={projectNames} />
          )}
        </Card>
      )}
    </div>
  );
}
