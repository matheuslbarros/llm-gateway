import type { MessageRole, NormalizedMessage, ToolCallRequest, Usage } from "@llm-gateway/shared";
import { openAiError } from "../errors.ts";
import type { SseEvent } from "./sse.ts";
import {
  type ApiFormat,
  asNumber,
  asRecord,
  asString,
  contentToText,
  type ParsedRequest,
  type ParsedResponse,
  type StreamAssembler,
} from "./types.ts";

function toRole(role: unknown): MessageRole {
  if (role === "system" || role === "developer") return "system";
  if (role === "assistant") return "assistant";
  return "user";
}

/** Maps one Responses API input or output item to a message, or undefined to leave it out. */
function itemToMessage(value: unknown): NormalizedMessage | undefined {
  const item = asRecord(value);
  if (!item) return undefined;
  const type = asString(item.type);
  if (type === undefined || type === "message") {
    return { role: toRole(item.role), text: contentToText(item.content) };
  }
  if (type === "function_call" || type === "custom_tool_call") {
    return {
      role: "assistant",
      text: "",
      toolCalls: [
        {
          id: asString(item.call_id) ?? "",
          name: asString(item.name) ?? "",
          arguments: asString(item.arguments) ?? asString(item.input) ?? "",
        },
      ],
    };
  }
  if (type === "function_call_output" || type === "custom_tool_call_output") {
    return {
      role: "tool",
      text: contentToText(item.output),
      toolCallId: asString(item.call_id) ?? "",
    };
  }
  if (type === "compaction" || type === "compaction_summary") {
    return { role: "system", text: "[earlier context compacted by the provider]" };
  }
  // Reasoning items are encrypted or summarized; they add nothing readable to the chat view.
  return undefined;
}

/** Joins tool calls that follow an assistant message into that message, as Chat Completions does. */
function mergeToolCalls(messages: NormalizedMessage[]): NormalizedMessage[] {
  const merged: NormalizedMessage[] = [];
  for (const message of messages) {
    const previous = merged.at(-1);
    if (message.role === "assistant" && message.toolCalls && previous?.role === "assistant") {
      merged[merged.length - 1] = {
        ...previous,
        toolCalls: [...(previous.toolCalls ?? []), ...message.toolCalls],
      };
      continue;
    }
    merged.push(message);
  }
  return merged;
}

export function responsesUsage(value: unknown): Usage | undefined {
  const usage = asRecord(value);
  if (!usage) return undefined;
  return {
    inputTokens: asNumber(usage.input_tokens),
    cachedInputTokens: asNumber(asRecord(usage.input_tokens_details)?.cached_tokens),
    cacheWriteTokens: 0,
    outputTokens: asNumber(usage.output_tokens),
    reasoningTokens: asNumber(asRecord(usage.output_tokens_details)?.reasoning_tokens),
  };
}

function parseRequest(body: Record<string, unknown>): ParsedRequest {
  const messages: NormalizedMessage[] = [];
  const instructions = asString(body.instructions);
  if (instructions) messages.push({ role: "system", text: instructions });
  if (typeof body.input === "string") messages.push({ role: "user", text: body.input });
  else if (Array.isArray(body.input)) {
    for (const item of body.input) {
      const message = itemToMessage(item);
      if (message) messages.push(message);
    }
  }
  const cacheKey = asString(body.prompt_cache_key);
  return {
    model: asString(body.model) ?? "",
    stream: body.stream === true,
    messages: mergeToolCalls(messages),
    ...(cacheKey ? { cacheKey } : {}),
  };
}

function finishReasonOf(response: Record<string, unknown>, toolCalls: number): string | undefined {
  const status = asString(response.status);
  if (status === "incomplete") {
    const reason = asString(asRecord(response.incomplete_details)?.reason);
    return reason === "max_output_tokens" ? "length" : (reason ?? "incomplete");
  }
  if (status === "failed") return "error";
  if (status === "cancelled") return "cancelled";
  if (status === "completed") return toolCalls > 0 ? "tool_calls" : "stop";
  return status;
}

function parseResponse(body: unknown): ParsedResponse {
  const response = asRecord(body) ?? {};
  const items = Array.isArray(response.output) ? response.output : [];
  const output = mergeToolCalls(
    items.map(itemToMessage).filter((m): m is NormalizedMessage => m !== undefined),
  );
  const toolCalls: ToolCallRequest[] = output.flatMap((m) => m.toolCalls ?? []);
  const outputText = output
    .filter((m) => m.role === "assistant" && m.text)
    .map((m) => m.text)
    .join("\n");
  const usage = responsesUsage(response.usage);
  const finishReason = finishReasonOf(response, toolCalls.length);
  const model = asString(response.model);
  const errorMessage = asString(asRecord(response.error)?.message);
  return {
    ...(model ? { model } : {}),
    output,
    outputText,
    toolCalls,
    ...(usage ? { usage } : {}),
    ...(finishReason ? { finishReason } : {}),
    ...(errorMessage ? { errorMessage } : {}),
  };
}

const FINAL_EVENTS = new Set(["response.completed", "response.incomplete", "response.failed"]);

function createAssembler(): StreamAssembler {
  let latest: Record<string, unknown> | undefined;
  let final: Record<string, unknown> | undefined;
  let sawOutput = false;
  let errorMessage: string | undefined;
  const doneItems = new Map<number, unknown>();

  function push(event: SseEvent): void {
    let data: Record<string, unknown> | undefined;
    try {
      data = asRecord(JSON.parse(event.data));
    } catch {
      return;
    }
    if (!data) return;
    const type = asString(data.type) ?? event.event ?? "";
    const response = asRecord(data.response);
    if (response) latest = response;
    if (FINAL_EVENTS.has(type) && response) final = response;
    if (type === "error") {
      errorMessage =
        asString(asRecord(data.error)?.message) ?? asString(data.message) ?? "Stream error";
    }
    if (
      type === "response.output_text.delta" ||
      type === "response.function_call_arguments.delta" ||
      type === "response.refusal.delta"
    ) {
      sawOutput = true;
    }
    if (type === "response.output_item.done") doneItems.set(asNumber(data.output_index), data.item);
  }

  function result(): unknown {
    if (final) return final;
    // The stream ended early: keep what arrived so the call can still be inspected.
    const output = [...doneItems.entries()].sort(([a], [b]) => a - b).map(([, item]) => item);
    return {
      ...latest,
      object: "response",
      status: "incomplete",
      incomplete_details: { reason: errorMessage ? "error" : "stream_ended_early" },
      output,
      ...(errorMessage ? { error: { message: errorMessage } } : {}),
    };
  }

  return {
    push,
    result,
    get sawOutput() {
      return sawOutput;
    },
  };
}

export const responses: ApiFormat = {
  api: "responses",
  path: "/responses",
  parseRequest,
  parseResponse,
  createAssembler,
  prepareUpstreamBody: () => undefined,
  errorBody: (message, type) => openAiError(message, type),
};
