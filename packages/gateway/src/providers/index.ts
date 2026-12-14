import type { IncomingMessage } from "node:http";
import type { ApiKind, ProviderName } from "@llm-gateway/shared";
import type { ApiFormat } from "../formats/types.ts";
import {
  anthropicToChatError,
  anthropicToChatResponse,
  type ChatStreamTranslator,
  chatToAnthropicRequest,
  createChatStreamTranslator,
  type ThinkingCache,
} from "./anthropic-translate.ts";

export const PROVIDER_NAMES = ["openai", "anthropic", "openrouter"] as const;

export interface ProviderConfig {
  readonly name: ProviderName;
  /** Base URL including the version, such as `https://api.openai.com/v1`. */
  readonly baseUrl: string;
  readonly apiKey?: string;
}

/** A model at a provider. */
export interface Target {
  readonly provider: ProviderName;
  readonly model: string;
}

export function targetName(target: Target): string {
  return `${target.provider}/${target.model}`;
}

/**
 * Which client APIs each provider can answer. OpenRouter speaks Chat Completions only; Anthropic
 * answers its own Messages API, and Chat Completions through translation.
 */
const SUPPORTED: Record<ProviderName, readonly ApiKind[]> = {
  openai: ["chat.completions", "responses"],
  anthropic: ["messages", "chat.completions"],
  openrouter: ["chat.completions"],
};

export function supports(provider: ProviderName, api: ApiKind): boolean {
  return SUPPORTED[provider].includes(api);
}

/** Converts a provider's answer when the client speaks another API. */
export interface Translation {
  response(upstreamBody: unknown): unknown;
  error(upstreamBody: unknown, status: number): unknown;
  stream(includeUsage: boolean): ChatStreamTranslator;
}

export interface UpstreamPlan {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string | Buffer;
  /** The format of the provider's answer, which the recorder and stream parser read. */
  readonly translation?: Translation;
  /** What was sent when it differs from the client's body, for the record. */
  readonly upstreamRequest?: unknown;
}

function headerValue(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/** The client's bytes when nothing needs to change, else the body sent again as JSON. */
function bodyFor(
  format: ApiFormat,
  body: Record<string, unknown>,
  rawBody: Buffer,
  model: string,
): string | Buffer {
  const prepared = format.prepareUpstreamBody(body);
  if (!prepared && body.model === model) return rawBody;
  return JSON.stringify({ ...(prepared ?? body), model });
}

/**
 * Builds the upstream request for one target. The provider's key replaces the project key; the
 * project key never leaves the gateway.
 */
export function planUpstream(
  provider: ProviderConfig,
  format: ApiFormat,
  body: Record<string, unknown>,
  rawBody: Buffer,
  model: string,
  req: IncomingMessage,
  thinkingCache: ThinkingCache,
): UpstreamPlan {
  const base = provider.baseUrl.replace(/\/$/, "");
  const accept = headerValue(req, "accept") ?? "application/json";
  const apiKey = provider.apiKey ?? "";

  if (provider.name === "anthropic") {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept,
      "x-api-key": apiKey,
      "anthropic-version": headerValue(req, "anthropic-version") ?? "2023-06-01",
    };
    if (format.api === "messages") {
      const beta = headerValue(req, "anthropic-beta");
      if (beta) headers["anthropic-beta"] = beta;
      return { url: `${base}/messages`, headers, body: bodyFor(format, body, rawBody, model) };
    }
    const upstreamRequest = chatToAnthropicRequest(body, model, thinkingCache);
    return {
      url: `${base}/messages`,
      headers: { ...headers, "anthropic-version": "2023-06-01" },
      body: JSON.stringify(upstreamRequest),
      upstreamRequest,
      translation: {
        response: (upstreamBody) => anthropicToChatResponse(upstreamBody, thinkingCache),
        error: anthropicToChatError,
        stream: (includeUsage) => createChatStreamTranslator(includeUsage, thinkingCache),
      },
    };
  }

  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept,
    authorization: `Bearer ${apiKey}`,
  };
  // OpenRouter shows this name on its activity page, which helps tell the gateway's calls apart.
  if (provider.name === "openrouter") headers["x-title"] = "llm-gateway";
  return { url: `${base}${format.path}`, headers, body: bodyFor(format, body, rawBody, model) };
}
