import type {
  CallAttempt,
  CallStats,
  CallSummary,
  DayStats,
  GroupStats,
  ModelHealth,
  ProjectOverview,
  ProviderHealth,
  ProviderName,
  TryStats,
} from "@llm-gateway/shared";
import type { ProviderConfig } from "../providers/index.ts";
import type { BreakerStatus } from "./reliability.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Nearest-rank percentile of numbers sorted from low to high. */
export function percentile(sorted: readonly number[], p: number): number | undefined {
  if (sorted.length === 0) return undefined;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

export function isTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** YYYY-MM-DD of an instant in a time zone. */
export function dayIn(instant: Date | string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(instant));
}

/** The range's days in the time zone, oldest first, ending today. */
export function rangeDays(days: number, timeZone: string, now: Date): string[] {
  const seen = new Set<string>();
  // Steps of 12 hours so a day that DST shortens or stretches is never skipped.
  for (let back = (days - 1) * 2; back >= 0; back -= 1) {
    seen.add(dayIn(new Date(now.getTime() - back * (DAY_MS / 2)), timeZone));
  }
  return [...seen].slice(-days);
}

/** Where to start reading calls: early enough to cover the first day in any time zone. */
export function rangeStart(days: number, now: Date): string {
  return new Date(now.getTime() - (days + 1) * DAY_MS).toISOString();
}

function triesOf(call: CallSummary): readonly CallAttempt[] {
  if (call.attempts && call.attempts.length > 0) return call.attempts;
  if (call.status === "aborted") return [];
  // Calls recorded before retries existed had one try.
  return [
    {
      provider: call.provider as ProviderName,
      model: call.model,
      startedAt: call.startedAt,
      latencyMs: call.latencyMs,
      outcome: call.status === "ok" ? "ok" : "final_error",
      httpStatus: call.httpStatus,
      ...(call.errorMessage ? { errorMessage: call.errorMessage } : {}),
    },
  ];
}

function callStats(calls: readonly CallSummary[]): CallStats {
  let errors = 0;
  let aborted = 0;
  let retried = 0;
  let fellBack = 0;
  let costUsd = 0;
  let unpriced = 0;
  let inputTokens = 0;
  let cachedInputTokens = 0;
  let outputTokens = 0;
  const latencies: number[] = [];
  for (const call of calls) {
    if (call.status === "error") errors += 1;
    if (call.status === "aborted") aborted += 1;
    if (call.status === "ok") latencies.push(call.latencyMs);
    const tries = call.attempts?.filter((a) => a.outcome !== "skipped_open") ?? [];
    if (tries.length > 1) retried += 1;
    const first = tries[0];
    const last = tries.at(-1);
    if (call.status === "ok" && first && last && first.provider !== last.provider) fellBack += 1;
    if (call.costUsd !== undefined) costUsd += call.costUsd;
    else if (call.usage) unpriced += 1;
    inputTokens += call.usage?.inputTokens ?? 0;
    cachedInputTokens += call.usage?.cachedInputTokens ?? 0;
    outputTokens += call.usage?.outputTokens ?? 0;
  }
  latencies.sort((a, b) => a - b);
  const p50 = percentile(latencies, 50);
  const p95 = percentile(latencies, 95);
  return {
    calls: calls.length,
    errors,
    aborted,
    retried,
    fellBack,
    // Rounded so float sums don't show as 0.30000000000000004.
    costUsd: Math.round(costUsd * 1e8) / 1e8,
    unpriced,
    inputTokens,
    cachedInputTokens,
    outputTokens,
    ...(p50 !== undefined ? { p50LatencyMs: p50 } : {}),
    ...(p95 !== undefined ? { p95LatencyMs: p95 } : {}),
  };
}

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

function groupStats(
  calls: readonly CallSummary[],
  keyOf: (c: CallSummary) => string,
): GroupStats[] {
  return [...groupBy(calls, keyOf)]
    .map(([key, group]) => ({ key, ...callStats(group) }))
    .sort((a, b) => b.costUsd - a.costUsd || b.calls - a.calls);
}

/** Cost, health and latency of a project's calls over the last `days` days. */
export function buildOverview(
  calls: readonly CallSummary[],
  options: { days: number; timeZone: string; now: Date },
): ProjectOverview {
  const days = rangeDays(options.days, options.timeZone, options.now);
  const first = days[0] ?? "";
  const byDayCalls = groupBy(
    calls.filter((c) => dayIn(c.startedAt, options.timeZone) >= first),
    (c) => dayIn(c.startedAt, options.timeZone),
  );
  const inRange = [...byDayCalls.values()].flat();
  const byDay: DayStats[] = days.map((day) => ({ day, ...callStats(byDayCalls.get(day) ?? []) }));
  return {
    days: options.days,
    timeZone: options.timeZone,
    totals: callStats(inRange),
    byDay,
    byModel: groupStats(inRange, (c) => c.model || c.requestedModel),
    byProvider: groupStats(inRange, (c) => c.provider),
  };
}

function tryStats(tries: readonly CallAttempt[]): TryStats {
  const sent = tries.filter((t) => t.outcome !== "skipped_open");
  const latencies = sent
    .filter((t) => t.outcome === "ok")
    .map((t) => t.latencyMs)
    .sort((a, b) => a - b);
  const p50 = percentile(latencies, 50);
  const p95 = percentile(latencies, 95);
  return {
    tries: sent.length,
    ok: latencies.length,
    failed: sent.filter((t) => t.outcome === "retryable_error").length,
    timeouts: sent.filter((t) => t.outcome === "timeout").length,
    rejected: sent.filter((t) => t.outcome === "final_error").length,
    skipped: tries.length - sent.length,
    ...(p50 !== undefined ? { p50LatencyMs: p50 } : {}),
    ...(p95 !== undefined ? { p95LatencyMs: p95 } : {}),
  };
}

/** How each provider's tries went, with its circuit breaker as it stands now. */
export function buildProviderHealth(
  calls: readonly CallSummary[],
  providers: readonly ProviderConfig[],
  breakers: readonly BreakerStatus[],
): ProviderHealth[] {
  const tries = calls.flatMap(triesOf);
  const byProvider = groupBy(tries, (t) => t.provider);
  return providers.map((provider) => {
    const own = byProvider.get(provider.name) ?? [];
    const breaker = breakers.find((b) => b.provider === provider.name);
    const lastFailure = own
      .filter((t) => t.outcome === "retryable_error" || t.outcome === "timeout")
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
    const models: ModelHealth[] = [...groupBy(own, (t) => t.model)]
      .map(([model, group]) => ({ model, ...tryStats(group) }))
      .sort((a, b) => b.tries - a.tries);
    return {
      name: provider.name,
      configured: Boolean(provider.apiKey),
      breaker: {
        state: breaker?.state ?? "closed",
        failures: breaker?.failures ?? 0,
        ...(breaker?.openedAt ? { openedAt: breaker.openedAt } : {}),
        ...(breaker?.lastError ? { lastError: breaker.lastError } : {}),
      },
      ...(lastFailure
        ? {
            lastFailure: {
              at: lastFailure.startedAt,
              message: lastFailure.errorMessage ?? `HTTP ${lastFailure.httpStatus ?? "error"}`,
              ...(lastFailure.httpStatus ? { httpStatus: lastFailure.httpStatus } : {}),
            },
          }
        : {}),
      ...tryStats(own),
      models,
    };
  });
}
