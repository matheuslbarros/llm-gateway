import type { NormalizedMessage, ToolCallRequest, Usage } from "@llm-gateway/shared";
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

/** Anthropic's error body, used for errors the gateway itself sends on `/v1/messages`. */
export function anthropicError(message: string, type = "api_error") {
  return { type: "error", error: { type, message } };
}

function blocksOf(content: unknown): Record<string, unknown>[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  if (!Array.isArray(content)) return [];
  return content.map(asRecord).filter((b): b is Record<string, unknown> => b !== undefined);
}

function toolCallOf(block: Record<string, unknown>): ToolCallRequest {
  return {
    id: asString(block.id) ?? "",
    name: asString(block.name) ?? "",
    arguments: JSON.stringify(block.input ?? {}),
  };
}

/** One Anthropic message can hold text, tool calls and tool results, so it may become several. */
function toMessages(value: unknown): NormalizedMessage[] {
  const record = asRecord(value);
  if (!record) return [];
  const role = record.role === "assistant" ? "assistant" : "user";
  const blocks = blocksOf(record.content);
  if (role === "assistant") {
    const text = blocks
      .filter((b) => b.type === "text")
      .map((b) => asString(b.text) ?? "")
      .join("");
    const toolCalls = blocks.filter((b) => b.type === "tool_use").map(toolCallOf);
    return [{ role, text, ...(toolCalls.length > 0 ? { toolCalls } : {}) }];
  }
  const messages: NormalizedMessage[] = [];
  const rest: Record<string, unknown>[] = [];
  for (const block of blocks) {
    if (block.type === "tool_result") {
      messages.push({
        role: "tool",
        text: contentToText(block.content),
        toolCallId: asString(block.tool_use_id) ?? "",
      });
    } else {
      rest.push(block);
    }
  }
  if (rest.length > 0) messages.push({ role: "user", text: contentToText(rest) });
  return messages;
}

export function anthropicUsage(value: unknown): Usage | undefined {
  const usage = asRecord(value);
  if (!usage) return undefined;
  const cacheRead = asNumber(usage.cache_read_input_tokens);
  const cacheWrite = asNumber(usage.cache_creation_input_tokens);
  return {
    // Anthropic counts cached tokens apart; the gateway's inputTokens includes them.
    inputTokens: asNumber(usage.input_tokens) + cacheRead + cacheWrite,
    cachedInputTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    outputTokens: asNumber(usage.output_tokens),
    reasoningTokens: 0,
  };
}

function parseRequest(body: Record<string, unknown>): ParsedRequest {
  const messages: NormalizedMessage[] = [];
  const system = contentToText(body.system);
  if (system) messages.push({ role: "system", text: system });
  if (Array.isArray(body.messages)) messages.push(...body.messages.flatMap(toMessages));
  return { model: asString(body.model) ?? "", stream: body.stream === true, messages };
}

function parseResponse(body: unknown): ParsedResponse {
  const record = asRecord(body);
  const error = asRecord(record?.error);
  const errorMessage = asString(error?.message);
  const output = record?.type === "message" ? toMessages({ ...record, role: "assistant" }) : [];
  const message = output[0];
  const usage = anthropicUsage(record?.usage);
  const finishReason = asString(record?.stop_reason);
  const model = asString(record?.model);
  return {
    ...(model ? { model } : {}),
    output,
    outputText: message?.text ?? "",
    toolCalls: message?.toolCalls ?? [],
    ...(usage ? { usage } : {}),
    ...(finishReason ? { finishReason } : {}),
    ...(errorMessage ? { errorMessage } : {}),
  };
}

interface PartialBlock {
  block: Record<string, unknown>;
  json: string;
}

/**
 * Rebuilds the final message from Anthropic's stream events. Tool inputs arrive as pieces of
 * JSON and are parsed when their block ends.
 */
export function createMessageAssembler(): StreamAssembler {
  let message: Record<string, unknown> = {};
  const blocks = new Map<number, PartialBlock>();
  let usage: Record<string, unknown> = {};
  let sawOutput = false;
  let errorMessage: string | undefined;

  function push(event: SseEvent): void {
    let data: Record<string, unknown> | undefined;
    try {
      data = asRecord(JSON.parse(event.data));
    } catch {
      return;
    }
    if (!data) return;
    const index = asNumber(data.index);
    switch (data.type) {
      case "message_start": {
        message = { ...asRecord(data.message) };
        usage = { ...asRecord(message.usage) };
        break;
      }
      case "content_block_start": {
        const block = { ...asRecord(data.content_block) };
        if (block.type === "tool_use") sawOutput = true;
        blocks.set(index, { block, json: "" });
        break;
      }
      case "content_block_delta": {
        const current = blocks.get(index);
        const delta = asRecord(data.delta);
        if (!current || !delta) break;
        if (delta.type === "text_delta") {
          current.block.text = `${asString(current.block.text) ?? ""}${asString(delta.text) ?? ""}`;
          sawOutput = true;
        } else if (delta.type === "input_json_delta") {
          current.json += asString(delta.partial_json) ?? "";
        } else if (delta.type === "thinking_delta") {
          current.block.thinking = `${asString(current.block.thinking) ?? ""}${asString(delta.thinking) ?? ""}`;
        } else if (delta.type === "signature_delta") {
          current.block.signature = asString(delta.signature) ?? "";
        }
        break;
      }
      case "content_block_stop": {
        const current = blocks.get(index);
        if (current?.block.type === "tool_use" && current.json) {
          try {
            current.block.input = JSON.parse(current.json);
          } catch {
            current.block.input = { _unparsed: current.json };
          }
        }
        break;
      }
      case "message_delta": {
        const delta = asRecord(data.delta);
        if (delta) message = { ...message, ...delta };
        usage = { ...usage, ...asRecord(data.usage) };
        break;
      }
      case "error": {
        errorMessage = asString(asRecord(data.error)?.message) ?? "Stream error";
        break;
      }
    }
  }

  function result(): unknown {
    const content = [...blocks.entries()].sort(([a], [b]) => a - b).map(([, b]) => b.block);
    return {
      ...message,
      type: "message",
      content,
      usage,
      ...(errorMessage ? { error: { type: "stream_error", message: errorMessage } } : {}),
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

export const messages: ApiFormat = {
  api: "messages",
  path: "/messages",
  parseRequest,
  parseResponse,
  createAssembler: createMessageAssembler,
  prepareUpstreamBody: () => undefined,
  errorBody: anthropicError,
};
