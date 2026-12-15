import type { StepEvent, ToolStep } from "@llm-gateway/shared";
import { z } from "zod";
import type { Store } from "../repos/types.ts";
import { newId } from "./keys.ts";
import type { LiveFeed } from "./live.ts";
import { sessionIdFor } from "./session-key.ts";

const MAX_EVENTS = 100;
const MAX_ATTRIBUTES = 20;

const attributeValue = z.union([z.string().max(500), z.number().finite(), z.boolean()]);

const eventSchema = z
  .object({
    kind: z.enum(["tool", "step"]).optional(),
    name: z.string().trim().min(1).max(200),
    toolCallId: z.string().min(1).max(200).optional(),
    startedAt: z.string().datetime({ offset: true }),
    endedAt: z.string().datetime({ offset: true }),
    status: z.enum(["ok", "error"]).default("ok"),
    error: z.string().max(2000).optional(),
    attributes: z
      .record(z.string().max(100), attributeValue)
      .refine((value) => Object.keys(value).length <= MAX_ATTRIBUTES, {
        message: `Send at most ${MAX_ATTRIBUTES} attributes.`,
      })
      .optional(),
  })
  .refine((event) => Date.parse(event.endedAt) >= Date.parse(event.startedAt), {
    message: "endedAt must not be before startedAt.",
    path: ["endedAt"],
  });

/**
 * The body of `POST /v1/events`. `session` is the value the app sends as `x-gateway-session`,
 * or its `prompt_cache_key` with `sessionSource: "cache_key"`, so the events land in the
 * session its calls are in.
 */
export const eventsBodySchema = z.object({
  session: z.string().trim().min(1).max(200),
  sessionSource: z.enum(["header", "cache_key"]).default("header"),
  events: z.array(eventSchema).min(1).max(MAX_EVENTS),
});

export type EventsBody = z.infer<typeof eventsBodySchema>;

/** Stores the reported events and tells live viewers. Returns what was stored. */
export async function recordEvents(
  store: Store,
  live: LiveFeed,
  projectId: string,
  body: EventsBody,
  now = new Date(),
): Promise<StepEvent[]> {
  const sessionId = sessionIdFor(projectId, body.sessionSource, body.session);
  const receivedAt = now.toISOString();
  const events: StepEvent[] = body.events.map((input) => {
    const startedAt = new Date(input.startedAt).toISOString();
    const endedAt = new Date(input.endedAt).toISOString();
    return {
      id: newId("evt"),
      projectId,
      sessionId,
      kind: input.kind ?? (input.toolCallId ? "tool" : "step"),
      name: input.name,
      ...(input.toolCallId ? { toolCallId: input.toolCallId } : {}),
      startedAt,
      endedAt,
      durationMs: Date.parse(endedAt) - Date.parse(startedAt),
      status: input.status,
      ...(input.error ? { error: input.error } : {}),
      ...(input.attributes ? { attributes: input.attributes } : {}),
      receivedAt,
    };
  });
  await store.events.insertMany(events);
  for (const event of events) {
    live.publish({
      type: "step.recorded",
      projectId,
      sessionId,
      itemId: event.id,
      at: receivedAt,
    });
  }
  return events;
}

/**
 * Puts the app's own report on the tool steps it matches by tool call id: exact times, and its
 * word on whether the run failed in place of the guess from the result's text. Returns the
 * steps and the events that matched no step, which the timeline shows on their own.
 */
export function mergeToolEvents(
  steps: readonly ToolStep[],
  events: readonly StepEvent[],
): { steps: ToolStep[]; events: StepEvent[] } {
  const reports = new Map<string, StepEvent>();
  for (const event of events) {
    if (event.kind === "tool" && event.toolCallId) {
      reports.set(`${event.sessionId}\u0000${event.toolCallId}`, event);
    }
  }
  const used = new Set<string>();
  const merged = steps.map((step): ToolStep => {
    const report = reports.get(`${step.sessionId}\u0000${step.toolCallId}`);
    if (!report) return step;
    used.add(report.id);
    return {
      ...step,
      startedAt: report.startedAt,
      endedAt: report.endedAt,
      durationMs: report.durationMs,
      timing: "exact",
      looksLikeError: report.status === "error",
      ...(report.error ? { reportedError: report.error } : {}),
    };
  });
  return { steps: merged, events: events.filter((event) => !used.has(event.id)) };
}
