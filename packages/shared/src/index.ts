/**
 * Types shared by the gateway and the dashboard. Types only: the dashboard imports them with
 * `import type`, so nothing here runs in the browser.
 */

/** The API the client called: OpenAI Chat Completions, OpenAI Responses or Anthropic Messages. */
export type ApiKind = "chat.completions" | "responses" | "messages";

export type ProviderName = "openai" | "anthropic" | "openrouter";

/** How one try at a provider ended. */
export type AttemptOutcome =
  | "ok"
  /** The provider answered with an error that retrying won't fix, such as a bad request. */
  | "final_error"
  /** A 429, a 5xx or a broken connection: retried, then the next provider is tried. */
  | "retryable_error"
  | "timeout"
  /** The provider's circuit breaker was open, so it was skipped. */
  | "skipped_open";

/** One try at one provider. A call has one when the first try worked. */
export interface CallAttempt {
  readonly provider: ProviderName;
  readonly model: string;
  readonly startedAt: string;
  readonly latencyMs: number;
  readonly outcome: AttemptOutcome;
  readonly httpStatus?: number;
  readonly errorMessage?: string;
  /** How long the gateway waited before the next try. */
  readonly waitMs?: number;
}

export type CallStatus = "ok" | "error" | "aborted";

export type MessageRole = "system" | "user" | "assistant" | "tool";

export interface ToolCallRequest {
  readonly id: string;
  readonly name: string;
  /** The arguments as the model sent them, usually a JSON string. */
  readonly arguments: string;
}

/** One message in a provider-neutral shape, for the chat view and for inference. */
export interface NormalizedMessage {
  readonly role: MessageRole;
  readonly text: string;
  readonly toolCalls?: readonly ToolCallRequest[];
  /** Set on tool results: the id of the tool call this message answers. */
  readonly toolCallId?: string;
}

export interface Usage {
  readonly inputTokens: number;
  /** Input tokens read from the provider's prompt cache. Part of inputTokens. */
  readonly cachedInputTokens: number;
  /** Input tokens written to the provider's prompt cache. Part of inputTokens. */
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
  /** Reasoning tokens. Part of outputTokens. */
  readonly reasoningTokens: number;
}

export interface ProjectSummary {
  readonly id: string;
  readonly name: string;
  readonly createdAt: string;
  readonly keyPrefix: string;
}

export interface CallSummary {
  readonly id: string;
  readonly projectId: string;
  readonly sessionId: string;
  readonly api: ApiKind;
  readonly provider: string;
  /** The model the client asked for, which can be an alias such as `fast`. */
  readonly requestedModel: string;
  /** The model the provider says answered, often a dated snapshot of the requested one. */
  readonly model: string;
  readonly stream: boolean;
  readonly status: CallStatus;
  readonly httpStatus: number;
  readonly errorMessage?: string;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly latencyMs: number;
  /** Time to first token, for streamed calls. */
  readonly ttftMs?: number;
  /** 1-based: which user message of the session this call belongs to. */
  readonly turn: number;
  /** 1-based position of the call in its session. */
  readonly sequence: number;
  readonly usage?: Usage;
  /** Undefined when the model has no price yet. */
  readonly costUsd?: number;
  readonly finishReason?: string;
  readonly messageCount: number;
  readonly lastUserText?: string;
  readonly outputText?: string;
  readonly toolCalls: readonly ToolCallRequest[];
  /** `provider/model` that answered, or that was tried last when every try failed. */
  readonly target?: string;
  /** Why that target was chosen: `alias:<name>`, `prefix`, `model-name` or `default`. */
  readonly routeRule?: string;
  /** Every try, in order. Missing on calls recorded before retries existed. */
  readonly attempts?: readonly CallAttempt[];
}

export interface CallBody {
  readonly callId: string;
  /** The request body as the client sent it (secrets are never in bodies). */
  readonly request: unknown;
  /** The final response: the JSON body, or the stream assembled into one object. */
  readonly response: unknown;
  readonly input: readonly NormalizedMessage[];
  readonly output: readonly NormalizedMessage[];
  /**
   * Set when the gateway translated the call, such as Chat Completions sent to Anthropic: what
   * actually went to the provider and what came back, before translation.
   */
  readonly upstream?: { readonly request: unknown; readonly response: unknown };
}

export interface CallDetail extends CallSummary {
  readonly body?: CallBody;
}

/** A tool run, inferred from the call that asked for it and the call that carried its result. */
export interface ToolStep {
  readonly id: string;
  readonly projectId: string;
  readonly sessionId: string;
  readonly toolCallId: string;
  readonly name: string;
  readonly arguments: string;
  readonly turn: number;
  readonly requestedByCallId: string;
  readonly resolvedByCallId?: string;
  /** When the requesting call ended. */
  readonly startedAt: string;
  /** When the call carrying the result started. Approximate: includes the client's own time. */
  readonly endedAt?: string;
  readonly durationMs?: number;
  readonly result?: string;
  /** A guess from the result's text; the client can't mark errors yet. */
  readonly looksLikeError: boolean;
}

/**
 * How the gateway found the session: the `x-gateway-session` header, the request's
 * `prompt_cache_key` (the harness sets one per session), or a hash of the conversation's start.
 */
export type SessionSource = "header" | "cache_key" | "inferred";

export interface SessionSummary {
  readonly id: string;
  readonly projectId: string;
  readonly source: SessionSource;
  readonly title: string;
  readonly firstAt: string;
  readonly lastAt: string;
  readonly callCount: number;
  readonly turnCount: number;
  readonly errorCount: number;
  readonly toolStepCount: number;
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
  /** Calls with usage but no price, so costUsd is a lower bound. */
  readonly unpricedCallCount: number;
  readonly models: readonly string[];
}

export interface SessionDetail {
  readonly session: SessionSummary;
  readonly calls: readonly CallSummary[];
  readonly toolSteps: readonly ToolStep[];
}

/** Prices in US dollars per million tokens. */
export interface ModelPrice {
  readonly model: string;
  readonly inputPerMillion: number;
  readonly cachedInputPerMillion: number;
  readonly cacheWritePerMillion: number;
  readonly outputPerMillion: number;
  /** ISO date the price starts to apply, so old calls keep the price of their day. */
  readonly effectiveFrom: string;
}

export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor?: string;
}
