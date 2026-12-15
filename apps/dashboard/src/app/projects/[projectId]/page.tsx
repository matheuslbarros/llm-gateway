import Link from "next/link";
import { EmptyState, ErrorState } from "@/components/error-state";
import { LiveUpdates } from "@/components/live-updates";
import { ProjectTabs } from "@/components/page-nav";
import { SessionFilterBar } from "@/components/session-filters";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Table, TBody, Td, THead, Th, Tr } from "@/components/ui/table";
import { api } from "@/lib/api";
import { formatAgo, formatCost, formatTokens, oneLine } from "@/lib/format";
import { load } from "@/lib/load";
import { describeFilters, filterQuery, readFilters } from "@/lib/session-filters";

export const dynamic = "force-dynamic";

const SOURCE_LABEL = { header: "header", cache_key: "cache key", inferred: "inferred" } as const;

export default async function SessionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { projectId } = await params;
  const search = await searchParams;
  const before = typeof search.before === "string" ? search.before : undefined;
  const filters = readFilters(search);
  const query = filterQuery(filters);
  const [projects, sessions, settings] = await Promise.all([
    load(api.listProjects),
    load(() => api.listSessions(projectId, query, before)),
    load(() => api.getSettings(projectId)),
  ]);
  const project = projects.ok ? projects.data.find((p) => p.id === projectId) : undefined;

  return (
    <div className="space-y-5">
      <div className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs text-faint">
              <Link href="/" className="hover:text-ink">
                Projects
              </Link>{" "}
              /
            </p>
            <h1 className="text-xl font-semibold tracking-tight">{project?.name ?? projectId}</h1>
          </div>
          <LiveUpdates projectId={projectId} />
        </div>
        <ProjectTabs projectId={projectId} current="sessions" />
      </div>
      <SessionFilterBar
        projectId={projectId}
        filters={filters}
        saved={settings.ok ? settings.data.savedFilters : []}
      />
      {!sessions.ok ? (
        <ErrorState title="Can't load sessions" message={sessions.message} />
      ) : sessions.data.items.length === 0 && query ? (
        <EmptyState title="No sessions match">
          Nothing matches {describeFilters(filters)}. Try fewer filters, or clear them.
        </EmptyState>
      ) : sessions.data.items.length === 0 ? (
        <EmptyState title="No sessions yet">
          Send a call through the gateway with this project's key and it shows up here.
        </EmptyState>
      ) : (
        <Card>
          <Table>
            <THead>
              <tr>
                <Th>Session</Th>
                <Th className="text-right">Calls</Th>
                <Th className="text-right">Turns</Th>
                <Th className="text-right">Tools</Th>
                <Th className="text-right">Errors</Th>
                <Th className="text-right">Tokens in / cached / out</Th>
                <Th className="text-right">Cost</Th>
                <Th>Models</Th>
                <Th className="text-right">Last call</Th>
              </tr>
            </THead>
            <TBody>
              {sessions.data.items.map((session) => (
                <Tr key={session.id}>
                  <Td className="max-w-[360px]">
                    <Link href={`/sessions/${session.id}`} className="block hover:text-call">
                      <span className="block truncate font-medium">
                        {oneLine(session.title, 90) || "(no user message)"}
                      </span>
                      <span className="mt-0.5 flex items-center gap-1.5 font-mono text-[11px] text-faint">
                        <Badge>{SOURCE_LABEL[session.source]}</Badge>
                        {session.id}
                      </span>
                    </Link>
                  </Td>
                  <Td className="text-right font-mono tabular-nums">{session.callCount}</Td>
                  <Td className="text-right font-mono tabular-nums">{session.turnCount}</Td>
                  <Td className="text-right font-mono tabular-nums">{session.toolStepCount}</Td>
                  <Td className="text-right font-mono tabular-nums">
                    {session.errorCount > 0 ? (
                      <span className="text-bad">{session.errorCount}</span>
                    ) : (
                      <span className="text-faint">0</span>
                    )}
                  </Td>
                  <Td className="text-right font-mono text-xs tabular-nums text-muted">
                    {formatTokens(session.inputTokens)} / {formatTokens(session.cachedInputTokens)}{" "}
                    / {formatTokens(session.outputTokens)}
                  </Td>
                  <Td className="text-right font-mono tabular-nums">
                    {formatCost(session.costUsd)}
                    {session.unpricedCallCount > 0 ? (
                      <span className="block text-[11px] text-warn">
                        {session.unpricedCallCount} unpriced
                      </span>
                    ) : null}
                  </Td>
                  <Td className="max-w-[180px] truncate font-mono text-xs text-muted">
                    {session.models.join(", ")}
                  </Td>
                  <Td className="whitespace-nowrap text-right text-xs text-muted">
                    {formatAgo(session.lastAt)}
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        </Card>
      )}
      {sessions.ok && sessions.data.nextCursor ? (
        <Link
          href={`/projects/${projectId}?${query ? `${query}&` : ""}before=${encodeURIComponent(sessions.data.nextCursor)}`}
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          Older sessions
        </Link>
      ) : null}
    </div>
  );
}
