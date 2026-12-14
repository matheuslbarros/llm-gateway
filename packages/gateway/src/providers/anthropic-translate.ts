import { createMessageAssembler } from "../formats/messages.ts";
import type { SseEvent } from "../formats/sse.ts";
import { asNumber, asRecord, asString, contentToText } from "../formats/types.ts";

/**
 * Translates OpenAI Chat Completions to Anthropic Messages and back, so a client written for
 * OpenAI can call Claude models through the gateway. What can't be translated is dropped and
 * listed in the README: sampling settings (new Claude models reject them), `n`, `logprobs`,
 * `seed` and audio.
 */

type Json = Record<string, unknown>;

/** Anthropic needs max_tokens; these match its own SDK's defaults for each mode. */
const DEFAULT_MAX_TOKENS = { stream: 64_000, nonStream: 16_000 } as const;
const THINKING_CACHE_SIZE = 2000;

/**
 * Remembers the full content of Claude's answers that asked for tools, keyed by tool call id.
 * Chat Completions has no place for thinking blocks, so when the client sends the answer back,
 * the gateway puts the original blocks back in. That keeps the prompt cache prefix identical and
 * gives Claude its own reasoning, as Anthropic asks.
 */
export function createThinkingCache(size = THINKING_CACHE_SIZE) {
  const entries = new Map<string, unknown[]>();
  return {
    remember(message: unknown): void {
      const content = asRecord(message)?.content;
      if (!Array.isArray(content)) return;
      const hasThinking = content.some((b) => {
        const type = asRecord(b)?.type;
        return type === "thinking" || type === "redacted_thinking";
      });
      if (!hasThinking) return;
      for (const block of content) {
        const record = asRecord(block);
        const id = record?.type === "tool_use" ? asString(record.id) : undefined;
        if (!id) continue;
        entries.delete(id);
        entries.set(id, content);
        if (entries.size > size) entries.delete(entries.keys().next().value as string);
      }
    },
    recall(toolCallId: string): unknown[] | undefined {
      return entries.get(toolCallId);
    },
  };
}

export type ThinkingCache = ReturnType<typeof createThinkingCache>;

function parseArguments(text: string): unknown {
  try {
    return JSON.parse(text || "{}");
  } catch {
    return {};
  }
}

/** A data URL becomes a base64 image block; any other URL is passed as a URL source. */
function imageBlock(part: Json): Json | undefined {
  const url = asString(asRecord(part.image_url)?.url) ?? asString(part.image_url);
  if (!url) return undefined;
  const match = /^data:([^;]+);base64,(.*)$/s.exec(url);
  if (match) {
    return { type: "image", source: { type: "base64", media_type: match[1], data: match[2] } };
  }
  return { type: "image", source: { type: "url", url } };
}

function userBlocks(content: unknown): Json[] {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  if (!Array.isArray(content)) return [];
  const blocks: Json[] = [];
  for (const raw of content) {
    const part = asRecord(raw);
    if (!part) continue;
    if (part.type === "text") blocks.push({ type: "text", text: asString(part.text) ?? "" });
    else if (part.type === "image_url") {
      const image = imageBlock(part);
      if (image) blocks.push(image);
    }
  }
  return blocks;
}

function assistantBlocks(message: Json, cache: ThinkingCache): Json[] {
  const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls.map(asRecord) : [];
  const firstId = asString(toolCalls[0]?.id);
  const remembered = firstId ? cache.recall(firstId) : undefined;
  if (remembered) return remembered as Json[];
  const blocks: Json[] = [];
  const text = contentToText(message.content);
  if (text) blocks.push({ type: "text", text });
  for (const call of toolCalls) {
    const fn = asRecord(call?.function);
    if (!call || !fn) continue;
    blocks.push({
      type: "tool_use",
      id: asString(call.id) ?? "",
      name: asString(fn.name) ?? "",
      input: parseArguments(asString(fn.arguments) ?? ""),
    });
  }
  return blocks;
}

/** Adds blocks to the last message when it has the same role; Anthropic wants roles to alternate. */
function append(messages: Json[], role: "user" | "assistant", blocks: Json[]): void {
  if (blocks.length === 0) return;
  const last = messages.at(-1);
  if (last?.role === role) (last.content as Json[]).push(...blocks);
  else messages.push({ role, content: [...blocks] });
}

function toolChoice(value: unknown, parallel: unknown): Json | undefined {
  const noParallel = parallel === false ? { disable_parallel_tool_use: true } : {};
  if (value === "none") return { type: "none" };
  if (value === "required") return { type: "any", ...noParallel };
  const name = asString(asRecord(asRecord(value)?.function)?.name);
  if (name) return { type: "tool", name, ...noParallel };
  if (value === "auto" || parallel === false) return { type: "auto", ...noParallel };
  return undefined;
}

function tools(value: unknown): Json[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result: Json[] = [];
  for (const raw of value) {
    const fn = asRecord(asRecord(raw)?.function);
    if (!fn) continue;
    const description = asString(fn.description);
    result.push({
      name: asString(fn.name) ?? "",
      ...(description ? { description } : {}),
      input_schema: asRecord(fn.parameters) ?? { type: "object", properties: {} },
    });
  }
  return result.length > 0 ? result : undefined;
}

const EFFORTS: Record<string, string> = {
  minimal: "low",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
};

/** Builds the Anthropic request for a Chat Completions request. */
export function chatToAnthropicRequest(body: Json, model: string, cache: ThinkingCache): Json {
  const system: Json[] = [];
  const messages: Json[] = [];
  for (const raw of Array.isArray(body.messages) ? body.messages : []) {
    const message = asRecord(raw);
    if (!message) continue;
    const role = asString(message.role);
    if (role === "system" || role === "developer") {
      const text = contentToText(message.content);
      if (text) system.push({ type: "text", text });
    } else if (role === "assistant") {
      append(messages, "assistant", assistantBlocks(message, cache));
    } else if (role === "tool") {
      append(messages, "user", [
        {
          type: "tool_result",
          tool_use_id: asString(message.tool_call_id) ?? "",
          content: contentToText(message.content),
        },
      ]);
    } else {
      append(messages, "user", userBlocks(message.content));
    }
  }

  const stream = body.stream === true;
  const maxTokens =
    asNumber(body.max_completion_tokens) ||
    asNumber(body.max_tokens) ||
    (stream ? DEFAULT_MAX_TOKENS.stream : DEFAULT_MAX_TOKENS.nonStream);
  const stop = typeof body.stop === "string" ? [body.stop] : body.stop;
  const effort = EFFORTS[asString(body.reasoning_effort) ?? ""];
  const schema = asRecord(asRecord(asRecord(body.response_format)?.json_schema)?.schema);
  const outputConfig = {
    ...(effort ? { effort } : {}),
    ...(schema ? { format: { type: "json_schema", schema } } : {}),
  };
  const choice = toolChoice(body.tool_choice, body.parallel_tool_calls);
  const toolList = tools(body.tools);
  const user = asString(body.user) ?? asString(body.safety_identifier);

  return {
    model,
    max_tokens: maxTokens,
    ...(system.length > 0 ? { system } : {}),
    messages,
    ...(toolList ? { tools: toolList } : {}),
    ...(choice ? { tool_choice: choice } : {}),
    ...(Array.isArray(stop) && stop.length > 0 ? { stop_sequences: stop } : {}),
    ...(Object.keys(outputConfig).length > 0 ? { output_config: outputConfig } : {}),
    ...(user ? { metadata: { user_id: user } } : {}),
    // Caches everything up to the last message, so each turn of a session reads the last one's.
    cache_control: { type: "ephemeral" },
    ...(stream ? { stream: true } : {}),
  };
}

const FINISH_REASONS: Record<string, string> = {
  end_turn: "stop",
  stop_sequence: "stop",
  pause_turn: "stop",
  max_tokens: "length",
  model_context_window_exceeded: "length",
  tool_use: "tool_calls",
  refusal: "content_filter",
};

function finishReason(stopReason: unknown): string | null {
  const reason = asString(stopReason);
  return reason ? (FINISH_REASONS[reason] ?? "stop") : null;
}

function chatUsageOf(usage: unknown): Json | undefined {
  const record = asRecord(usage);
  if (!record) return undefined;
  const cacheRead = asNumber(record.cache_read_input_tokens);
  const cacheWrite = asNumber(record.cache_creation_input_tokens);
  const input = asNumber(record.input_tokens) + cacheRead + cacheWrite;
  const output = asNumber(record.output_tokens);
  return {
    prompt_tokens: input,
    completion_tokens: output,
    total_tokens: input + output,
    prompt_tokens_details: { cached_tokens: cacheRead, cache_creation_tokens: cacheWrite },
  };
}

function toolCallsOf(content: unknown[]): Json[] {
  return content
    .map(asRecord)
    .filter((b): b is Json => b?.type === "tool_use")
    .map((b) => ({
      id: asString(b.id) ?? "",
      type: "function",
      function: { name: asString(b.name) ?? "", arguments: JSON.stringify(b.input ?? {}) },
    }));
}

/** Builds the Chat Completions response for an Anthropic message. */
export function anthropicToChatResponse(message: unknown, cache: ThinkingCache): Json {
  const record = asRecord(message) ?? {};
  cache.remember(record);
  const content = Array.isArray(record.content) ? record.content : [];
  const text = content
    .map(asRecord)
    .filter((b) => b?.type === "text")
    .map((b) => asString(b?.text) ?? "")
    .join("");
  const toolCalls = toolCallsOf(content);
  const usage = chatUsageOf(record.usage);
  const error = asRecord(record.error);
  return {
    id: asString(record.id) ?? "",
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: asString(record.model) ?? "",
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: text || null,
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        },
        finish_reason: finishReason(record.stop_reason),
      },
    ],
    ...(usage ? { usage } : {}),
    ...(error ? { error: { message: asString(error.message) ?? "", type: "provider_error" } } : {}),
  };
}

/** Turns an Anthropic error body into OpenAI's error shape, keeping the message. */
export function anthropicToChatError(body: unknown, status: number): Json {
  const error = asRecord(asRecord(body)?.error);
  const message =
    asString(error?.message) ??
    (typeof body === "string" && body ? body : `Anthropic answered ${status}.`);
  return {
    error: { message, type: asString(error?.type) ?? "provider_error", param: null, code: null },
  };
}

export interface ChatStreamTranslator {
  /** Takes one Anthropic event and returns the Chat Completions SSE text to send, if any. */
  push(event: SseEvent): string;
  /** The closing text: the usage chunk if asked for, and `[DONE]`. */
  end(): string;
  readonly sawOutput: boolean;
  /** The answer in both shapes, for the record. */
  result(): { client: unknown; upstream: unknown };
}

/** Converts Anthropic stream events into Chat Completions chunks as they arrive. */
export function createChatStreamTranslator(
  includeUsage: boolean,
  cache: ThinkingCache,
): ChatStreamTranslator {
  const assembler = createMessageAssembler();
  const toolIndexes = new Map<number, number>();
  let id = "";
  let model = "";
  const created = Math.floor(Date.now() / 1000);
  let ended = false;

  function chunk(delta: Json, finish: string | null = null): string {
    const data = {
      id,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [{ index: 0, delta, finish_reason: finish }],
    };
    return `data: ${JSON.stringify(data)}\n\n`;
  }

  function push(event: SseEvent): string {
    assembler.push(event);
    let data: Json | undefined;
    try {
      data = asRecord(JSON.parse(event.data));
    } catch {
      return "";
    }
    if (!data) return "";
    const index = asNumber(data.index);
    switch (data.type) {
      case "message_start": {
        const message = asRecord(data.message);
        id = asString(message?.id) ?? "";
        model = asString(message?.model) ?? "";
        return chunk({ role: "assistant", content: "" });
      }
      case "content_block_start": {
        const block = asRecord(data.content_block);
        if (block?.type !== "tool_use") return "";
        const toolIndex = toolIndexes.size;
        toolIndexes.set(index, toolIndex);
        return chunk({
          tool_calls: [
            {
              index: toolIndex,
              id: asString(block.id) ?? "",
              type: "function",
              function: { name: asString(block.name) ?? "", arguments: "" },
            },
          ],
        });
      }
      case "content_block_delta": {
        const delta = asRecord(data.delta);
        if (delta?.type === "text_delta") return chunk({ content: asString(delta.text) ?? "" });
        const toolIndex = toolIndexes.get(index);
        if (delta?.type === "input_json_delta" && toolIndex !== undefined) {
          return chunk({
            tool_calls: [
              { index: toolIndex, function: { arguments: asString(delta.partial_json) ?? "" } },
            ],
          });
        }
        return "";
      }
      case "message_delta":
        return chunk({}, finishReason(asRecord(data.delta)?.stop_reason));
      case "error": {
        const error = asRecord(data.error);
        const body = {
          error: { message: asString(error?.message) ?? "Stream error", type: "provider_error" },
        };
        return `data: ${JSON.stringify(body)}\n\n`;
      }
      default:
        return "";
    }
  }

  function end(): string {
    if (ended) return "";
    ended = true;
    let text = "";
    if (includeUsage) {
      const usage = chatUsageOf(asRecord(assembler.result())?.usage);
      const data = { id, object: "chat.completion.chunk", created, model, choices: [], usage };
      text += `data: ${JSON.stringify(data)}\n\n`;
    }
    return `${text}data: [DONE]\n\n`;
  }

  return {
    push,
    end,
    get sawOutput() {
      return assembler.sawOutput;
    },
    result() {
      const upstream = assembler.result();
      return { client: anthropicToChatResponse(upstream, cache), upstream };
    },
  };
}
