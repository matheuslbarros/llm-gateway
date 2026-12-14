import type { ApiKind, NormalizedMessage, ToolCallRequest, Usage } from "@llm-gateway/shared";
import type { SseEvent } from "./sse.ts";

/** What the gateway reads from a request body, in a provider-neutral shape. */
export interface ParsedRequest {
  readonly model: string;
  readonly stream: boolean;
  readonly messages: readonly NormalizedMessage[];
  /** `prompt_cache_key`, when the client sent one. */
  readonly cacheKey?: string;
}

/** What the gateway reads from a final response, streamed or not. */
export interface ParsedResponse {
  readonly model?: string;
  readonly output: readonly NormalizedMessage[];
  readonly outputText: string;
  readonly toolCalls: readonly ToolCallRequest[];
  readonly usage?: Usage;
  readonly finishReason?: string;
  /** Set when the provider reported an error inside a 200 stream. */
  readonly errorMessage?: string;
}

/** Rebuilds one final response object from the events of a stream. */
export interface StreamAssembler {
  push(event: SseEvent): void;
  /** True once the first text or tool-call piece arrived, for time to first token. */
  readonly sawOutput: boolean;
  /** The assembled response, shaped like the API's non-streamed response. */
  result(): unknown;
}

export interface ApiFormat {
  readonly api: ApiKind;
  /** The path after `/v1`. */
  readonly path: string;
  parseRequest(body: Record<string, unknown>): ParsedRequest;
  parseResponse(body: unknown): ParsedResponse;
  createAssembler(): StreamAssembler;
  /**
   * Returns a changed body to send upstream, or undefined to send the client's bytes unchanged.
   * Only Chat Completions needs this: it reports usage in a stream only when asked.
   */
  prepareUpstreamBody(body: Record<string, unknown>): Record<string, unknown> | undefined;
  /** An error body in this API's shape, for errors the gateway sends itself. */
  errorBody(message: string, type?: string): unknown;
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Turns content that may be a string or a list of parts into plain text for the chat view. */
export function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const part of content) {
    if (typeof part === "string") {
      parts.push(part);
      continue;
    }
    const record = asRecord(part);
    if (!record) continue;
    const text = asString(record.text) ?? asString(record.refusal);
    if (text !== undefined) parts.push(text);
    else if (typeof record.type === "string") parts.push(`[${record.type.replace(/^input_/, "")}]`);
  }
  return parts.join("\n");
}
