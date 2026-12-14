import type { BreakerState, ProviderHealth } from "@llm-gateway/shared";
import { AutoRefresh } from "@/components/auto-refresh";
import { ErrorState } from "@/components/error-state";
import { RangePicker, rangeFrom } from "@/components/page-nav";
import { Badge } from "@/components/ui/badge";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TBody, Td, THead, Th, Tr } from "@/components/ui/table";
import { api } from "@/lib/api";
import { formatAgo, formatDuration, formatPercent, oneLine } from "@/lib/format";
import { load } from "@/lib/load";

export const dynamic = "force-dynamic";

const BREAKER: Record<
  BreakerState,
  { label: string; tone: "good" | "warn" | "bad"; icon: string }
> = {
  closed: { label: "Breaker closed", tone: "good", icon: "●" },
  half_open: { label: "Testing with one call", tone: "warn", icon: "◐" },
  open: { label: "Breaker open: skipped", tone: "bad", icon: "○" },
};

/** How each try ended, as one thin bar with the counts beside it. */
const OUTCOMES = [
  { key: "ok", name: "Worked", color: "var(--color-status-good)" },
  { key: "failed", name: "Failed (429, 5xx)", color: "var(--color-status-critical)" },
  { key: "timeouts", name: "Timed out", color: "var(--color-status-warning)" },
  { key: "rejected", name: "Refused (4xx)", color: "var(--color-status-serious)" },
] as const;

function OutcomeBar({ provider }: { provider: ProviderHealth }) {
  const parts = OUTCOMES.map((o) => ({ ...o, value: provider[o.key] })).filter((p) => p.value > 0);
  const label = parts.map((p) => `${p.name}: ${p.value}`).join(", ") || "No tries";
  return (
    <div role="img" aria-label={label} className="flex h-2 w-full gap-0.5">
      {parts.length === 0 ? <div className="h-full w-full rounded-full bg-raised" /> : null}
      {parts.map((p) => (
        <div
          key={p.key}
          className="h-full rounded-full"
          style={{ flexGrow: p.value, background: p.color }}
          title={`${p.name}: ${p.value}`}
        />
      ))}
    </div>
  );
}

function ProviderCard({ provider }: { provider: ProviderHealth }) {
  const breaker = BREAKER[provider.breaker.state];
  return (
    <Card>
      <CardHeader>
        <CardTitle className="font-mono">{provider.name}</CardTitle>
        <div className="flex items-center gap-1.5">
          {provider.configured ? null : <Badge>No API key</Badge>}
          <Badge tone={breaker.tone}>
            <span aria-hidden>{breaker.icon}</span>
            {breaker.label}
          </Badge>
        </div>
      </CardHeader>
      <div className="space-y-3 p-4">
        <dl className="grid grid-cols-3 gap-3 text-sm md:grid-cols-6">
          {[
            ["Tries", String(provider.tries)],
            ["Worked", formatPercent(provider.ok, provider.tries)],
            ["Failed", String(provider.failed)],
            ["Timed out", String(provider.timeouts)],
            ["p50", formatDuration(provider.p50LatencyMs)],
            ["p95", formatDuration(provider.p95LatencyMs)],
          ].map(([label, value]) => (
            <div key={label}>
              <dt className="text-[11px] uppercase tracking-wide text-faint">{label}</dt>
              <dd className="mt-0.5 font-mono text-ink">{value}</dd>
            </div>
          ))}
        </dl>
        <OutcomeBar provider={provider} />
        <div className="space-y-1 text-xs text-muted">
          {provider.skipped > 0 ? (
            <p>Skipped {provider.skipped} times while its breaker was open.</p>
          ) : null}
          {provider.breaker.state !== "closed" && provider.breaker.openedAt ? (
            <p>Breaker opened {formatAgo(provider.breaker.openedAt)}.</p>
          ) : null}
          {provider.lastFailure ? (
            <p>
              Last failure {formatAgo(provider.lastFailure.at)}:{" "}
              <span className="text-ink">{oneLine(provider.lastFailure.message, 140)}</span>
            </p>
          ) : null}
        </div>
        {provider.models.length > 0 ? (
          <Table>
            <THead>
              <tr>
                <Th>Model</Th>
                <Th className="text-right">Tries</Th>
                <Th className="text-right">Worked</Th>
                <Th className="text-right">Failed / timed out / refused</Th>
                <Th className="text-right">p50 / p95</Th>
              </tr>
            </THead>
            <TBody>
              {provider.models.map((model) => (
                <Tr key={model.model}>
                  <Td className="font-mono text-xs">{model.model}</Td>
                  <Td className="text-right font-mono tabular-nums">{model.tries}</Td>
                  <Td className="text-right font-mono tabular-nums">
                    {formatPercent(model.ok, model.tries)}
                  </Td>
                  <Td className="text-right font-mono tabular-nums text-muted">
                    {model.failed} / {model.timeouts} / {model.rejected}
                  </Td>
                  <Td className="whitespace-nowrap text-right font-mono text-xs tabular-nums text-muted">
                    {formatDuration(model.p50LatencyMs)} / {formatDuration(model.p95LatencyMs)}
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        ) : null}
      </div>
    </Card>
  );
}

export default async function ProvidersPage({
  searchParams,
}: {
  searchParams: Promise<{ days?: string }>;
}) {
  const days = rangeFrom((await searchParams).days, 1);
  const report = await load(() => api.getProviders(days));
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Providers</h1>
          <p className="text-sm text-muted">
            Every try at every provider, across all projects. The breaker shows its state right now.
          </p>
        </div>
        <AutoRefresh />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <RangePicker basePath="/providers" days={days} />
        <ul className="flex flex-wrap gap-3 text-xs text-muted">
          {OUTCOMES.map((o) => (
            <li key={o.key} className="flex items-center gap-1.5">
              <span aria-hidden className="size-2.5 rounded-sm" style={{ background: o.color }} />
              {o.name}
            </li>
          ))}
        </ul>
      </div>
      {!report.ok ? (
        <ErrorState title="Can't load providers" message={report.message} />
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          {report.data.providers.map((provider) => (
            <ProviderCard key={provider.name} provider={provider} />
          ))}
        </div>
      )}
    </div>
  );
}
