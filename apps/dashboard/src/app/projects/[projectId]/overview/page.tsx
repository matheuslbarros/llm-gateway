import type { GroupStats, ProjectOverview } from "@llm-gateway/shared";
import Link from "next/link";
import { ColumnChart } from "@/components/charts/column-chart";
import { LineChart } from "@/components/charts/line-chart";
import { EmptyState, ErrorState } from "@/components/error-state";
import { LiveUpdates } from "@/components/live-updates";
import { ProjectTabs, RangePicker, rangeFrom, ShareBar } from "@/components/page-nav";
import { Stat } from "@/components/stat";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TBody, Td, THead, Th, Tr } from "@/components/ui/table";
import { api } from "@/lib/api";
import { shortDay } from "@/lib/chart";
import { formatCost, formatDuration, formatPercent, formatTokens } from "@/lib/format";
import { load } from "@/lib/load";

export const dynamic = "force-dynamic";

/** Days are cut in the dashboard's own time zone, which is yours when it runs on your machine. */
function timeZone(): string {
  return process.env.DASHBOARD_TIME_ZONE || Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function Breakdown({
  title,
  label,
  groups,
  totalCost,
}: {
  title: string;
  label: string;
  groups: readonly GroupStats[];
  totalCost: number;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <Table>
        <THead>
          <tr>
            <Th>{label}</Th>
            <Th className="text-right">Calls</Th>
            <Th className="text-right">Errors</Th>
            <Th className="text-right">p50 / p95</Th>
            <Th className="text-right">Tokens in / cached / out</Th>
            <Th className="text-right">Cost</Th>
            <Th>Share of cost</Th>
          </tr>
        </THead>
        <TBody>
          {groups.map((group) => (
            <Tr key={group.key}>
              <Td className="max-w-[240px] truncate font-mono text-xs">{group.key}</Td>
              <Td className="text-right font-mono tabular-nums">{group.calls}</Td>
              <Td className="text-right font-mono tabular-nums">
                {group.errors > 0 ? (
                  <span className="text-bad">
                    {group.errors} ({formatPercent(group.errors, group.calls)})
                  </span>
                ) : (
                  <span className="text-faint">0</span>
                )}
              </Td>
              <Td className="whitespace-nowrap text-right font-mono text-xs tabular-nums text-muted">
                {formatDuration(group.p50LatencyMs)} / {formatDuration(group.p95LatencyMs)}
              </Td>
              <Td className="text-right font-mono text-xs tabular-nums text-muted">
                {formatTokens(group.inputTokens)} / {formatTokens(group.cachedInputTokens)} /{" "}
                {formatTokens(group.outputTokens)}
              </Td>
              <Td className="text-right font-mono tabular-nums">
                {formatCost(group.costUsd)}
                {group.unpriced > 0 ? (
                  <span className="block text-[11px] text-warn">{group.unpriced} unpriced</span>
                ) : null}
              </Td>
              <Td>
                <div className="flex items-center gap-2">
                  <ShareBar
                    part={group.costUsd}
                    whole={totalCost}
                    label={`${formatPercent(group.costUsd, totalCost)} of the cost`}
                  />
                  <span className="font-mono text-xs tabular-nums text-muted">
                    {formatPercent(group.costUsd, totalCost)}
                  </span>
                </div>
              </Td>
            </Tr>
          ))}
        </TBody>
      </Table>
    </Card>
  );
}

function Charts({ overview }: { overview: ProjectOverview }) {
  const days = overview.byDay;
  const costPoints = days.map((d) => ({ label: shortDay(d.day), values: { cost: d.costUsd } }));
  const callPoints = days.map((d) => ({
    label: shortDay(d.day),
    values: { worked: d.calls - d.errors, errors: d.errors },
  }));
  const latencyPoints = days.map((d) => ({
    label: shortDay(d.day),
    values: { p50: d.p50LatencyMs, p95: d.p95LatencyMs },
  }));
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <ColumnChart
        title="Cost per day"
        subtitle="US dollars, from the price table"
        unit="usd"
        series={[{ key: "cost", name: "Cost", color: "var(--color-series-1)" }]}
        points={costPoints}
      />
      <ColumnChart
        title="Calls per day"
        subtitle="Errors are calls that failed after every retry and fallback"
        unit="count"
        series={[
          { key: "worked", name: "Worked", color: "var(--color-series-1)" },
          { key: "errors", name: "Errors", color: "var(--color-status-critical)" },
        ]}
        points={callPoints}
      />
      <div className="lg:col-span-2">
        <LineChart
          title="Latency per day"
          subtitle="Whole call, from request to last byte, over calls that worked"
          unit="ms"
          series={[
            { key: "p50", name: "p50", color: "var(--color-series-1)" },
            { key: "p95", name: "p95", color: "var(--color-series-2)" },
          ]}
          points={latencyPoints}
        />
      </div>
    </div>
  );
}

export default async function OverviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ days?: string }>;
}) {
  const { projectId } = await params;
  const days = rangeFrom((await searchParams).days);
  const zone = timeZone();
  const [projects, overview] = await Promise.all([
    load(api.listProjects),
    load(() => api.getOverview(projectId, days, zone)),
  ]);
  const project = projects.ok ? projects.data.find((p) => p.id === projectId) : undefined;
  const basePath = `/projects/${projectId}/overview`;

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
        <ProjectTabs projectId={projectId} current="overview" />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <RangePicker basePath={basePath} days={days} />
        <p className="text-xs text-faint">Days in {zone}</p>
      </div>
      {!overview.ok ? (
        <ErrorState title="Can't load the overview" message={overview.message} />
      ) : overview.data.totals.calls === 0 ? (
        <EmptyState title="No calls in this range">
          Pick a longer range, or send a call through the gateway with this project's key.
        </EmptyState>
      ) : (
        <OverviewBody overview={overview.data} />
      )}
    </div>
  );
}

function OverviewBody({ overview }: { overview: ProjectOverview }) {
  const { totals } = overview;
  return (
    <>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat
          label="Cost"
          value={formatCost(totals.costUsd)}
          {...(totals.unpriced > 0
            ? { hint: `${totals.unpriced} calls have no price yet`, tone: "warn" as const }
            : {})}
        />
        <Stat
          label="Calls"
          value={totals.calls.toLocaleString("en-US")}
          hint={`${totals.retried} retried · ${totals.fellBack} fell back`}
        />
        <Stat
          label="Error rate"
          value={formatPercent(totals.errors, totals.calls)}
          hint={`${totals.errors} failed · ${totals.aborted} stopped by the client`}
          {...(totals.errors > 0 ? { tone: "bad" as const } : {})}
        />
        <Stat label="Latency p50" value={formatDuration(totals.p50LatencyMs)} />
        <Stat label="Latency p95" value={formatDuration(totals.p95LatencyMs)} />
        <Stat
          label="Cache hits"
          value={formatPercent(totals.cachedInputTokens, totals.inputTokens)}
          hint={`${formatTokens(totals.cachedInputTokens)} of ${formatTokens(totals.inputTokens)} input tokens`}
        />
      </div>
      <Charts overview={overview} />
      <Breakdown
        title="By model"
        label="Model"
        groups={overview.byModel}
        totalCost={totals.costUsd}
      />
      <Breakdown
        title="By provider"
        label="Provider"
        groups={overview.byProvider}
        totalCost={totals.costUsd}
      />
    </>
  );
}
