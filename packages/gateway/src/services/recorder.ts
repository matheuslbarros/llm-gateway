import type {
  ApiKind,
  CallAttempt,
  CallStatus,
  NormalizedMessage,
  ProviderName,
  ToolStep,
} from "@llm-gateway/shared";
import type { ApiFormat, ParsedRequest, ParsedResponse } from "../formats/types.ts";
import type { CallRecord, Store } from "../repos/types.ts";
import { saveBody } from "./body-store.ts";
import { costOf, findPrice } from "./cost.ts";
import { newId } from "./keys.ts";
import { createLiveFeed, type LiveFeed } from "./live.ts";
import { type SessionIdentity, sessionTitle } from "./session-key.ts";

export interface CallOutcome {
  readonly callId: string;
  readonly projectId: string;
  readonly provider: ProviderName;
  /** `provider/model` that answered, or was tried last. */
  readonly target?: string;
  readonly routeRule?: string;
  readonly attempts?: readonly CallAttempt[];
  readonly format: ApiFormat;
  readonly requestBody: Record<string, unknown>;
  readonly request: ParsedRequest;
  readonly session: SessionIdentity;
  readonly startedAt: Date;
  readonly endedAt: Date;
  readonly ttftMs?: number;
  readonly httpStatus: number;
  readonly status: CallStatus;
  readonly errorMessage?: string;
  /** The JSON response, the assembled stream, or the error body. */
  readonly responseBody: unknown;
  /** What went to the provider and came back, when the gateway translated the call. */
  readonly upstream?: { readonly request: unknown; readonly response: unknown };
}

const TEXT_PREVIEW = 300;
const TOOL_RESULT_KEPT = 4000;
const ERROR_WORDS = /\b(error|exception|failed|failure|traceback|denied|not found|refused)\b/i;

function preview(text: string | undefined, length = TEXT_PREVIEW): string | undefined {
  if (!text) return undefined;
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

/** A guess from the start of a tool result. The client can't flag errors through the API. */
export function looksLikeError(result: string): boolean {
  return ERROR_WORDS.test(result.slice(0, 200));
}

/**
 * A call starts a turn when its last message is the user's. The exception is a retry: the same
 * messages sent again after a call that failed belong to that call's turn.
 */
function startsNewTurn(
  request: ParsedRequest,
  previous: CallRecord | undefined,
  lastUserText: string | undefined,
): boolean {
  if (!previous) return true;
  if (request.messages.at(-1)?.role !== "user") return false;
  const isRetry =
    previous.status !== "ok" &&
    previous.messageCount === request.messages.length &&
    (previous.lastUserText ?? "") === (preview(lastUserText) ?? "");
  return !isRetry;
}

const EMPTY_RESPONSE: ParsedResponse = { output: [], outputText: "", toolCalls: [] };

/**
 * Writes each finished call: the call, its bodies, the tool steps it opened or closed, and its
 * share of the session totals. Calls of one session are written one at a time, in the order
 * they finish, because each call's turn and sequence come from the session so far.
 */
export function createRecorder(
  store: Store,
  log: (message: string) => void = console.error,
  live: LiveFeed = createLiveFeed(),
) {
  const queues = new Map<string, Promise<void>>();

  async function write(outcome: CallOutcome): Promise<void> {
    const { request, session } = outcome;
    const parsed =
      outcome.responseBody === undefined
        ? EMPTY_RESPONSE
        : outcome.format.parseResponse(outcome.responseBody);
    const startedAt = outcome.startedAt.toISOString();
    const endedAt = outcome.endedAt.toISOString();

    const current = await store.sessions.findById(session.id);
    const previous = current ? await store.calls.findLast(session.id) : undefined;
    const previousTurn = current?.turnCount ?? 0;
    const lastUser = [...request.messages].reverse().find((m) => m.role === "user");
    const turn = startsNewTurn(request, previous, lastUser?.text) ? previousTurn + 1 : previousTurn;
    const sequence = (current?.callCount ?? 0) + 1;

    const model = parsed.model ?? request.model;
    const price = parsed.usage
      ? findPrice(await store.prices.list(), [model, request.model], startedAt)
      : undefined;
    const costUsd = parsed.usage && price ? costOf(parsed.usage, price) : undefined;

    const errorMessage = outcome.errorMessage ?? parsed.errorMessage;
    const status: CallStatus =
      outcome.status === "ok" && parsed.errorMessage ? "error" : outcome.status;

    const call: CallRecord = {
      id: outcome.callId,
      projectId: outcome.projectId,
      sessionId: session.id,
      api: outcome.format.api satisfies ApiKind,
      provider: outcome.provider,
      requestedModel: request.model,
      model,
      stream: request.stream,
      status,
      httpStatus: outcome.httpStatus,
      ...(errorMessage ? { errorMessage: preview(errorMessage, 1000) } : {}),
      startedAt,
      endedAt,
      latencyMs: outcome.endedAt.getTime() - outcome.startedAt.getTime(),
      ...(outcome.ttftMs !== undefined ? { ttftMs: outcome.ttftMs } : {}),
      turn,
      sequence,
      ...(parsed.usage ? { usage: parsed.usage } : {}),
      ...(costUsd !== undefined ? { costUsd } : {}),
      ...(parsed.finishReason ? { finishReason: parsed.finishReason } : {}),
      messageCount: request.messages.length,
      ...(lastUser?.text ? { lastUserText: preview(lastUser.text) } : {}),
      ...(parsed.outputText ? { outputText: preview(parsed.outputText) } : {}),
      toolCalls: parsed.toolCalls,
      ...(outcome.target ? { target: outcome.target } : {}),
      ...(outcome.routeRule ? { routeRule: outcome.routeRule } : {}),
      ...(outcome.attempts ? { attempts: [...outcome.attempts] } : {}),
    };

    const newSteps = await updateToolSteps(outcome, call, request.messages, parsed);

    await store.calls.insert(call);
    await saveBody(
      store,
      outcome.projectId,
      {
        callId: call.id,
        request: outcome.requestBody,
        response: outcome.responseBody ?? null,
        input: request.messages,
        output: parsed.output,
        ...(outcome.upstream ? { upstream: outcome.upstream } : {}),
      },
      startedAt,
    );
    await store.sessions.applyCall({
      sessionId: session.id,
      projectId: outcome.projectId,
      key: session.key,
      source: session.source,
      title: sessionTitle(request),
      at: startedAt,
      turn,
      model,
      inputTokens: parsed.usage?.inputTokens ?? 0,
      cachedInputTokens: parsed.usage?.cachedInputTokens ?? 0,
      outputTokens: parsed.usage?.outputTokens ?? 0,
      costUsd: costUsd ?? 0,
      unpriced: parsed.usage !== undefined && costUsd === undefined,
      isError: status === "error",
      newToolSteps: newSteps,
    });
  }

  /**
   * Closes the steps whose results this call carries, then opens a step for each tool call in
   * its answer. A step's time is the gap between the two calls: the client's tool run plus
   * whatever else it did in between.
   */
  async function updateToolSteps(
    outcome: CallOutcome,
    call: CallRecord,
    input: readonly NormalizedMessage[],
    parsed: ParsedResponse,
  ): Promise<number> {
    const results = new Map<string, string>();
    for (const message of input) {
      if (message.role === "tool" && message.toolCallId) {
        results.set(message.toolCallId, message.text);
      }
    }
    if (results.size > 0) {
      const open = await store.toolSteps.findOpen(call.sessionId, [...results.keys()]);
      for (const step of open) {
        const result = results.get(step.toolCallId) ?? "";
        await store.toolSteps.resolve(step.id, {
          resolvedByCallId: call.id,
          endedAt: call.startedAt,
          durationMs: Math.max(0, outcome.startedAt.getTime() - Date.parse(step.startedAt)),
          result: result.slice(0, TOOL_RESULT_KEPT),
          looksLikeError: looksLikeError(result),
        });
      }
    }
    const steps: ToolStep[] = parsed.toolCalls.map((toolCall) => ({
      id: newId("step"),
      projectId: call.projectId,
      sessionId: call.sessionId,
      toolCallId: toolCall.id,
      name: toolCall.name,
      arguments: toolCall.arguments,
      turn: call.turn,
      requestedByCallId: call.id,
      startedAt: call.endedAt,
      looksLikeError: false,
    }));
    await store.toolSteps.insertMany(steps);
    return steps.length;
  }

  function record(outcome: CallOutcome): Promise<void> {
    const previous = queues.get(outcome.session.id) ?? Promise.resolve();
    const next = previous
      .then(() => write(outcome))
      .then(() =>
        live.publish({
          type: "call.recorded",
          projectId: outcome.projectId,
          sessionId: outcome.session.id,
          itemId: outcome.callId,
          at: outcome.endedAt.toISOString(),
        }),
      )
      .then(() => undefined)
      .catch((error: unknown) => {
        log(`Could not record call ${outcome.callId}: ${String(error)}`);
      });
    queues.set(outcome.session.id, next);
    void next.finally(() => {
      if (queues.get(outcome.session.id) === next) queues.delete(outcome.session.id);
    });
    return next;
  }

  /** Resolves once every call recorded so far is written. Tests and shutdown use it. */
  async function idle(): Promise<void> {
    await Promise.all([...queues.values()]);
  }

  /** Tells live viewers a call has begun, before its answer arrives. */
  function started(event: { projectId: string; sessionId: string; callId: string; at: Date }) {
    live.publish({
      type: "call.started",
      projectId: event.projectId,
      sessionId: event.sessionId,
      itemId: event.callId,
      at: event.at.toISOString(),
    });
  }

  return { record, idle, started, live };
}

export type Recorder = ReturnType<typeof createRecorder>;
