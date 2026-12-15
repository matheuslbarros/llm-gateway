import type { CallSummary, SessionDetail, StepEvent, ToolStep } from "@llm-gateway/shared";

export type TimelineRow =
  | { readonly kind: "turn"; readonly key: string; readonly turn: number; readonly text: string }
  | {
      readonly kind: "call";
      readonly key: string;
      readonly call: CallSummary;
      readonly offset: number;
      readonly width: number;
    }
  | {
      readonly kind: "tool";
      readonly key: string;
      readonly step: ToolStep;
      readonly offset: number;
      readonly width: number;
    }
  | {
      readonly kind: "event";
      readonly key: string;
      readonly event: StepEvent;
      readonly offset: number;
      readonly width: number;
    };

export interface Timeline {
  readonly rows: readonly TimelineRow[];
  readonly startedAt: string;
  readonly durationMs: number;
}

const MIN_WIDTH = 0.6;

/**
 * Lays a session out as rows for the waterfall: a header per turn, each call in order, under
 * each call the tool steps it asked for, then the app's own reported steps that began after
 * it. Offsets and widths are percentages of the session's whole span, so bars line up.
 */
export function buildTimeline(detail: SessionDetail): Timeline {
  const { calls, toolSteps } = detail;
  const events = detail.events ?? [];
  if (calls.length === 0) return { rows: [], startedAt: detail.session.firstAt, durationMs: 0 };

  const start = Math.min(
    ...calls.map((c) => Date.parse(c.startedAt)),
    ...events.map((e) => Date.parse(e.startedAt)),
  );
  const ends = [
    ...calls.map((c) => Date.parse(c.endedAt)),
    ...toolSteps.map((s) => Date.parse(s.endedAt ?? s.startedAt)),
    ...events.map((e) => Date.parse(e.endedAt)),
  ];
  const span = Math.max(1, Math.max(...ends) - start);

  function place(from: number, to: number) {
    const offset = Math.min(((from - start) / span) * 100, 100 - MIN_WIDTH);
    const width = Math.max(MIN_WIDTH, ((to - from) / span) * 100);
    return { offset, width: Math.min(width, 100 - offset) };
  }

  const stepsByCall = new Map<string, ToolStep[]>();
  for (const step of toolSteps) {
    const list = stepsByCall.get(step.requestedByCallId) ?? [];
    list.push(step);
    stepsByCall.set(step.requestedByCallId, list);
  }

  const ordered = [...calls].sort((a, b) => a.sequence - b.sequence);
  // Each event goes after the last call that started before it; earlier ones go first.
  const eventsAfter = new Map<string, StepEvent[]>();
  const eventsBefore: StepEvent[] = [];
  for (const event of [...events].sort((a, b) => a.startedAt.localeCompare(b.startedAt))) {
    const at = Date.parse(event.startedAt);
    const call = ordered.findLast((c) => Date.parse(c.startedAt) <= at);
    if (!call) {
      eventsBefore.push(event);
      continue;
    }
    const list = eventsAfter.get(call.id) ?? [];
    list.push(event);
    eventsAfter.set(call.id, list);
  }
  const eventRow = (event: StepEvent): TimelineRow => ({
    kind: "event",
    key: event.id,
    event,
    ...place(Date.parse(event.startedAt), Date.parse(event.endedAt)),
  });

  const rows: TimelineRow[] = [];
  let currentTurn = 0;
  for (const call of ordered) {
    if (call.turn !== currentTurn) {
      currentTurn = call.turn;
      rows.push({
        kind: "turn",
        key: `turn-${call.turn}`,
        turn: call.turn,
        text: call.lastUserText ?? "",
      });
      if (rows.length === 1) rows.push(...eventsBefore.map(eventRow));
    }
    rows.push({
      kind: "call",
      key: call.id,
      call,
      ...place(Date.parse(call.startedAt), Date.parse(call.endedAt)),
    });
    for (const step of stepsByCall.get(call.id) ?? []) {
      const from = Date.parse(step.startedAt);
      rows.push({
        kind: "tool",
        key: step.id,
        step,
        ...place(from, step.endedAt ? Date.parse(step.endedAt) : from),
      });
    }
    rows.push(...(eventsAfter.get(call.id) ?? []).map(eventRow));
  }
  return { rows, startedAt: new Date(start).toISOString(), durationMs: span };
}

/** How a call went, in one word, for badges and bar colours. */
export function callTone(call: CallSummary): "ok" | "error" | "warning" {
  if (call.status === "error") return "error";
  if (call.status === "aborted") return "warning";
  if (call.finishReason && !NORMAL_FINISH.has(call.finishReason)) return "warning";
  return "ok";
}

/** Finish reasons that mean the model ended on its own, across the three APIs. */
const NORMAL_FINISH = new Set(["stop", "tool_calls", "end_turn", "tool_use", "stop_sequence"]);

/**
 * A short label when the gateway needed more than one try: "2 tries", or "fell back" when
 * another provider answered. Undefined when the first try answered.
 */
export function retryLabel(call: CallSummary): string | undefined {
  const attempts = call.attempts ?? [];
  if (attempts.length <= 1) return undefined;
  const providers = new Set(
    attempts.filter((a) => a.outcome !== "skipped_open").map((a) => a.provider),
  );
  if (providers.size > 1 || attempts.some((a) => a.outcome === "skipped_open")) return "fell back";
  return `${attempts.length} tries`;
}
