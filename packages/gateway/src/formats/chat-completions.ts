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
  if (role === "tool" || role === "function") return "tool";
  return "user";
}

function toToolCalls(value: unknown): ToolCallRequest[] {
  if (!Array.isArray(value)) return [];
  const calls: ToolCallRequest[] = [];
  for (const item of value) {
    const record = asRecord(item);
    const fn = asRecord(record?.function);
    if (!record || !fn) continue;
    calls.push({
      id: asString(record.id) ?? "",
      name: asString(fn.name) ?? "",
      arguments: asString(fn.arguments) ?? "",
    });
  }
  return calls;
}

function toMessage(value: unknown): NormalizedMessage | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const role = toRole(record.role);
  const toolCalls = toToolCalls(record.tool_calls);
  const toolCallId = asString(record.tool_call_id);
  return {
    role,
    text: contentToText(record.content),
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
    ...(toolCallId ? { toolCallId } : {}),
  };
}

export function chatUsage(value: unknown): Usage | undefined {
  const usage = asRecord(value);
  if (!usage) return undefined;
  return {
    inputTokens: asNumber(usage.prompt_tokens),
    cachedInputTokens: asNumber(asRecord(usage.prompt_tokens_details)?.cached_tokens),
    // Not an OpenAI field: the gateway adds it when it translates an Anthropic answer.
    cacheWriteTokens: asNumber(asRecord(usage.prompt_tokens_details)?.cache_creation_tokens),
    outputTokens: asNumber(usage.completion_tokens),
    reasoningTokens: asNumber(asRecord(usage.completion_tokens_details)?.reasoning_tokens),
  };
}

function parseRequest(body: Record<string, unknown>): ParsedRequest {
  const messages = Array.isArray(body.messages)
    ? body.messages.map(toMessage).filter((m): m is NormalizedMessage => m !== undefined)
    : [];
  const cacheKey = asString(body.prompt_cache_key);
  return {
    model: asString(body.model) ?? "",
    stream: body.stream === true,
    messages,
    ...(cacheKey ? { cacheKey } : {}),
  };
}

function parseResponse(body: unknown): ParsedResponse {
  const record = asRecord(body);
  const choice = asRecord(Array.isArray(record?.choices) ? record.choices[0] : undefined);
  const message = toMessage({ role: "assistant", ...asRecord(choice?.message) });
  const usage = chatUsage(record?.usage);
  const finishReason = asString(choice?.finish_reason);
  const model = asString(record?.model);
  return {
    ...(model ? { model } : {}),
    output: message ? [message] : [],
    outputText: message?.text ?? "",
    toolCalls: message?.toolCalls ?? [],
    ...(usage ? { usage } : {}),
    ...(finishReason ? { finishReason } : {}),
  };
}

interface PartialToolCall {
  id: string;
  name: string;
  arguments: string;
}

function createAssembler(): StreamAssembler {
  let id = "";
  let model = "";
  let created = 0;
  let content = "";
  let finishReason: string | null = null;
  let usage: unknown;
  let sawOutput = false;
  let errorMessage: string | undefined;
  const toolCalls = new Map<number, PartialToolCall>();

  function push(event: SseEvent): void {
    if (event.data === "[DONE]") return;
    let chunk: Record<string, unknown> | undefined;
    try {
      chunk = asRecord(JSON.parse(event.data));
    } catch {
      return;
    }
    if (!chunk) return;
    const error = asRecord(chunk.error);
    if (error) errorMessage = asString(error.message) ?? "Stream error";
    id ||= asString(chunk.id) ?? "";
    model ||= asString(chunk.model) ?? "";
    created ||= asNumber(chunk.created);
    if (chunk.usage) usage = chunk.usage;
    const choice = asRecord(Array.isArray(chunk.choices) ? chunk.choices[0] : undefined);
    if (!choice) return;
    finishReason = asString(choice.finish_reason) ?? finishReason;
    const delta = asRecord(choice.delta);
    const text = asString(delta?.content);
    if (text) {
      content += text;
      sawOutput = true;
    }
    if (!Array.isArray(delta?.tool_calls)) return;
    for (const raw of delta.tool_calls) {
      const piece = asRecord(raw);
      if (!piece) continue;
      sawOutput = true;
      const index = asNumber(piece.index);
      const current = toolCalls.get(index) ?? { id: "", name: "", arguments: "" };
      const fn = asRecord(piece.function);
      current.id ||= asString(piece.id) ?? "";
      current.name += asString(fn?.name) ?? "";
      current.arguments += asString(fn?.arguments) ?? "";
      toolCalls.set(index, current);
    }
  }

  function result(): unknown {
    const calls = [...toolCalls.entries()].sort(([a], [b]) => a - b).map(([, call]) => call);
    return {
      id,
      object: "chat.completion",
      created,
      model,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: content || null,
            ...(calls.length > 0
              ? {
                  tool_calls: calls.map((call) => ({
                    id: call.id,
                    type: "function",
                    function: { name: call.name, arguments: call.arguments },
                  })),
                }
              : {}),
          },
          finish_reason: finishReason,
        },
      ],
      ...(usage ? { usage } : {}),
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

function prepareUpstreamBody(body: Record<string, unknown>): Record<string, unknown> | undefined {
  if (body.stream !== true) return undefined;
  const options = asRecord(body.stream_options);
  if (options?.include_usage === true) return undefined;
  return { ...body, stream_options: { ...options, include_usage: true } };
}

export const chatCompletions: ApiFormat = {
  api: "chat.completions",
  path: "/chat/completions",
  parseRequest,
  parseResponse(body) {
    const parsed = parseResponse(body);
    const error = asRecord(asRecord(body)?.error);
    const errorMessage = asString(error?.message);
    return errorMessage ? { ...parsed, errorMessage } : parsed;
  },
  createAssembler,
  prepareUpstreamBody,
  errorBody: (message, type) => openAiError(message, type),
};
