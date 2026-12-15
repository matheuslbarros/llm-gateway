import type {
  CallSummary,
  Issue,
  IssueKind,
  IssueSeverity,
  IssueThresholds,
  ModelPrice,
  ProjectSettings,
  SessionSummary,
  ToolStep,
} from "@llm-gateway/shared";
import { findPrice } from "./cost.ts";

export const ISSUE_KINDS: readonly IssueKind[] = [
  "tool_loop",
  "tool_error_streak",
  "runaway_turn",
  "retry_storm",
  "cut_off",
  "context_near_limit",
  "cache_drop",
  "costly_session",
];

export const DEFAULT_SETTINGS: ProjectSettings = {
  thresholds: {
    toolLoopRepeats: 3,
    toolErrorStreak: 3,
    runawayTurnCalls: 25,
    retryStormTries: 5,
    contextShare: 0.8,
    costlySessionFactor: 3,
  },
  retentionDays: 30,
  savedFilters: [],
  alerts: { timeZone: "UTC", seriousIssues: true },
};

/** A project's settings with defaults for anything it never saved. */
export function projectSettings(project: {
  readonly settings?: Partial<ProjectSettings> | undefined;
}): ProjectSettings {
  return {
    thresholds: { ...DEFAULT_SETTINGS.thresholds, ...project.settings?.thresholds },
    retentionDays: project.settings?.retentionDays ?? DEFAULT_SETTINGS.retentionDays,
    savedFilters: project.settings?.savedFilters ?? [],
    alerts: project.settings?.alerts ?? DEFAULT_SETTINGS.alerts,
  };
}

/** Kinds that raise an alert when the project's rules ask for serious issues. */
export function isSerious(kind: IssueKind): boolean {
  return SEVERITY[kind] === "serious";
}

const SEVERITY: Record<IssueKind, IssueSeverity> = {
  tool_loop: "serious",
  tool_error_streak: "serious",
  runaway_turn: "serious",
  retry_storm: "warning",
  cut_off: "warning",
  context_near_limit: "warning",
  cache_drop: "warning",
  costly_session: "warning",
};

const CUT_OFF_REASONS = new Set(["length", "max_tokens"]);
/** Below this, a drop in cached tokens is noise rather than a lost cache. */
const CACHE_DROP_MIN_TOKENS = 1024;
/** The median needs a few sessions before "costly" means anything. */
const COSTLY_MIN_SESSIONS = 5;

export interface SessionInput {
  readonly session: Pick<SessionSummary, "id" | "projectId" | "title">;
  /** By sequence. */
  readonly calls: readonly CallSummary[];
  /** By start time. */
  readonly toolSteps: readonly ToolStep[];
}

type IssueDraft = Omit<Issue, "id" | "severity" | "projectId" | "sessionId" | "sessionTitle">;

/** The same JSON written with other spacing or key order counts as the same arguments. */
function sameArgumentsKey(args: string): string {
  try {
    return JSON.stringify(sortKeys(JSON.parse(args)));
  } catch {
    return args.trim();
  }
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, inner]) => [key, sortKeys(inner)]),
    );
  }
  return value;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function toolLoops(input: SessionInput, t: IssueThresholds): IssueDraft[] {
  const groups = new Map<string, ToolStep[]>();
  for (const step of input.toolSteps) {
    const key = `${step.turn}\u0000${step.name}\u0000${sameArgumentsKey(step.arguments)}`;
    groups.set(key, [...(groups.get(key) ?? []), step]);
  }
  return [...groups.values()]
    .filter((steps) => steps.length >= t.toolLoopRepeats)
    .map((steps) => {
      const first = steps[0] as ToolStep;
      const repeat = steps[t.toolLoopRepeats - 1] as ToolStep;
      return {
        kind: "tool_loop" as const,
        turn: first.turn,
        callId: repeat.requestedByCallId,
        at: repeat.startedAt,
        message: `${first.name} ran ${steps.length} times with the same arguments in turn ${first.turn}.`,
      };
    });
}

function toolErrorStreaks(input: SessionInput, t: IssueThresholds): IssueDraft[] {
  const drafts: IssueDraft[] = [];
  let run: ToolStep[] = [];
  function close(): void {
    const last = run.at(-1);
    if (last && run.length >= t.toolErrorStreak) {
      const names = [...new Set(run.map((s) => s.name))].join(", ");
      drafts.push({
        kind: "tool_error_streak",
        turn: last.turn,
        callId: last.resolvedByCallId ?? last.requestedByCallId,
        at: last.endedAt ?? last.startedAt,
        message: `${run.length} tool results in a row look like errors (${names}).`,
      });
    }
    run = [];
  }
  for (const step of input.toolSteps) {
    if (step.result === undefined) continue;
    if (step.looksLikeError) run.push(step);
    else close();
  }
  close();
  return drafts;
}

function runawayTurns(input: SessionInput, t: IssueThresholds): IssueDraft[] {
  const byTurn = new Map<number, CallSummary[]>();
  for (const call of input.calls) byTurn.set(call.turn, [...(byTurn.get(call.turn) ?? []), call]);
  return [...byTurn.entries()]
    .filter(([, calls]) => calls.length > t.runawayTurnCalls)
    .map(([turn, calls]) => {
      const over = calls[t.runawayTurnCalls] as CallSummary;
      return {
        kind: "runaway_turn" as const,
        turn,
        callId: over.id,
        at: over.startedAt,
        message: `Turn ${turn} made ${calls.length} model calls, over the limit of ${t.runawayTurnCalls}.`,
      };
    });
}

function failedTries(call: CallSummary): number {
  return (call.attempts ?? []).filter(
    (a) => a.outcome === "retryable_error" || a.outcome === "timeout",
  ).length;
}

function retryStorms(input: SessionInput, t: IssueThresholds): IssueDraft[] {
  const hit = input.calls.filter((c) => failedTries(c) > 0);
  const total = hit.reduce((sum, call) => sum + failedTries(call), 0);
  if (total < t.retryStormTries) return [];
  const worst = [...hit].sort((a, b) => failedTries(b) - failedTries(a))[0] as CallSummary;
  return [
    {
      kind: "retry_storm",
      callId: worst.id,
      turn: worst.turn,
      at: (hit.at(-1) as CallSummary).startedAt,
      message: `${total} ${total === 1 ? "try" : "tries"} failed with a 429, 5xx or timeout, across ${plural(hit.length, "call")}.`,
    },
  ];
}

function cutOffs(input: SessionInput): IssueDraft[] {
  return input.calls
    .filter((c) => c.finishReason && CUT_OFF_REASONS.has(c.finishReason))
    .map((call) => ({
      kind: "cut_off" as const,
      turn: call.turn,
      callId: call.id,
      at: call.startedAt,
      message: `The answer stopped at the output token limit (${formatTokens(call.usage?.outputTokens)} tokens out).`,
    }));
}

function contextNearLimit(
  input: SessionInput,
  t: IssueThresholds,
  prices: readonly ModelPrice[],
): IssueDraft[] {
  for (const call of [...input.calls].reverse()) {
    const used = call.usage?.inputTokens;
    if (!used) continue;
    const window = findPrice(
      prices,
      [call.model, call.requestedModel],
      call.startedAt,
    )?.contextWindow;
    if (!window || used / window <= t.contextShare) continue;
    return [
      {
        kind: "context_near_limit",
        turn: call.turn,
        callId: call.id,
        at: call.startedAt,
        message: `Input reached ${Math.round((used / window) * 100)}% of ${call.model}'s ${formatTokens(window)}-token context window.`,
      },
    ];
  }
  return [];
}

/**
 * A call whose cached input fell to under half the previous call's while its prompt didn't
 * shrink: something early in the prompt changed, so the provider's cache stopped matching.
 */
function cacheDrops(input: SessionInput): IssueDraft[] {
  const drafts: IssueDraft[] = [];
  let previous: CallSummary | undefined;
  for (const call of input.calls) {
    if (!call.usage) continue;
    const before = previous?.usage;
    if (
      previous &&
      before &&
      previous.model === call.model &&
      before.cachedInputTokens >= CACHE_DROP_MIN_TOKENS &&
      call.usage.cachedInputTokens < before.cachedInputTokens / 2 &&
      call.usage.inputTokens >= before.inputTokens * 0.9
    ) {
      drafts.push({
        kind: "cache_drop",
        turn: call.turn,
        callId: call.id,
        at: call.startedAt,
        message: `Cached input fell from ${formatTokens(before.cachedInputTokens)} to ${formatTokens(call.usage.cachedInputTokens)} tokens while the prompt kept growing.`,
      });
    }
    previous = call;
  }
  return drafts;
}

function formatTokens(tokens: number | undefined): string {
  if (tokens === undefined) return "?";
  if (tokens >= 1_000_000) return `${Number((tokens / 1_000_000).toFixed(1))}M`;
  if (tokens >= 1000) return `${Number((tokens / 1000).toFixed(1))}k`;
  return String(tokens);
}

function finish(input: SessionInput, drafts: readonly IssueDraft[]): Issue[] {
  return drafts.map((draft) => ({
    id: `${input.session.id}:${draft.kind}:${draft.callId ?? draft.turn ?? 0}`,
    severity: SEVERITY[draft.kind],
    projectId: input.session.projectId,
    sessionId: input.session.id,
    sessionTitle: input.session.title,
    ...draft,
  }));
}

/** Every per-session pattern, newest first. */
export function detectSessionIssues(
  input: SessionInput,
  thresholds: IssueThresholds,
  prices: readonly ModelPrice[],
): Issue[] {
  const drafts = [
    ...toolLoops(input, thresholds),
    ...toolErrorStreaks(input, thresholds),
    ...runawayTurns(input, thresholds),
    ...retryStorms(input, thresholds),
    ...cutOffs(input),
    ...contextNearLimit(input, thresholds, prices),
    ...cacheDrops(input),
  ];
  return finish(input, drafts).sort((a, b) => b.at.localeCompare(a.at));
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] as number)
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

/** Sessions that cost much more than the project's usual session. */
export function costlySessions(
  sessions: readonly SessionSummary[],
  thresholds: IssueThresholds,
): Issue[] {
  const costs = sessions.filter((s) => s.costUsd > 0).map((s) => s.costUsd);
  if (costs.length < COSTLY_MIN_SESSIONS) return [];
  const typical = median(costs);
  if (typical <= 0) return [];
  return sessions
    .filter((s) => s.costUsd > typical * thresholds.costlySessionFactor)
    .map((session) => {
      const times = session.costUsd / typical;
      return finish({ session, calls: [], toolSteps: [] }, [
        {
          kind: "costly_session",
          at: session.lastAt,
          message: `Cost $${session.costUsd.toFixed(4)}, ${times.toFixed(1)} times the project's median session ($${typical.toFixed(4)}).`,
        },
      ])[0] as Issue;
    });
}

/** Counts per kind in a fixed order, so a summary row never jumps around. */
export function countByKind(issues: readonly Issue[]): { kind: IssueKind; count: number }[] {
  return ISSUE_KINDS.map((kind) => ({
    kind,
    count: issues.filter((issue) => issue.kind === kind).length,
  }));
}
