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
  /** A guess from the result's text, or the app's own word when it reported the step. */
  readonly looksLikeError: boolean;
  /**
   * `exact` when the app reported the tool's own start and end through `/v1/events`; the
   * times above are then the app's. Otherwise the gap between the two calls.
   */
  readonly timing?: "exact";
  /** The error the app reported for this tool run, if any. */
  readonly reportedError?: string;
}

/**
 * Something the app did between calls, reported through `POST /v1/events`: a tool run with its
 * exact times, or a step of its own, like planning, retrieval or waiting for a person.
 */
export interface StepEvent {
  readonly id: string;
  readonly projectId: string;
  readonly sessionId: string;
  /** `tool` with a `toolCallId` sharpens that tool step; `step` is a step of the app's own. */
  readonly kind: "tool" | "step";
  readonly name: string;
  readonly toolCallId?: string;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly durationMs: number;
  readonly status: "ok" | "error";
  readonly error?: string;
  readonly attributes?: Readonly<Record<string, string | number | boolean>>;
  readonly receivedAt: string;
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
  /** The app's own steps, reported through `/v1/events`. Tool reports are merged into `toolSteps`. */
  readonly events: readonly StepEvent[];
  /** Patterns found in this session. Costly-session checks need the whole project, so they are left out. */
  readonly issues: readonly Issue[];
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
  /** The model's context window in tokens, for the context-near-limit check. */
  readonly contextWindow?: number;
}

export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor?: string;
}

/** Numbers for a slice of calls: a whole range, one day, one model or one provider. */
export interface CallStats {
  readonly calls: number;
  /** Calls that ended in an error after every retry and fallback. */
  readonly errors: number;
  /** Calls the client stopped before the answer ended. */
  readonly aborted: number;
  /** Calls that needed more than one try, at the same provider or the next one. */
  readonly retried: number;
  /** Calls answered by a provider other than the first one tried. */
  readonly fellBack: number;
  readonly costUsd: number;
  /** Calls with usage but no price, so costUsd is a lower bound. */
  readonly unpriced: number;
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly outputTokens: number;
  /** Over calls that worked. Missing when none did. */
  readonly p50LatencyMs?: number;
  readonly p95LatencyMs?: number;
}

export interface DayStats extends CallStats {
  /** YYYY-MM-DD in the time zone the overview was asked for. */
  readonly day: string;
}

export interface GroupStats extends CallStats {
  /** The model or provider name. */
  readonly key: string;
}

export interface ProjectOverview {
  readonly days: number;
  readonly timeZone: string;
  readonly totals: CallStats;
  /** Every day of the range, oldest first, including days with no calls. */
  readonly byDay: readonly DayStats[];
  /** Most expensive first. */
  readonly byModel: readonly GroupStats[];
  readonly byProvider: readonly GroupStats[];
}

export type BreakerState = "closed" | "open" | "half_open";

/** Tries at one model of one provider, counted from every call's attempts. */
export interface TryStats {
  /** Tries actually sent, so skips by an open breaker don't count. */
  readonly tries: number;
  readonly ok: number;
  /** 429s, 5xx and broken connections. */
  readonly failed: number;
  readonly timeouts: number;
  /** Requests the provider refused, such as a 400: the client's fault, not the provider's. */
  readonly rejected: number;
  /** Times the breaker was open, so the provider was skipped. */
  readonly skipped: number;
  /** Over tries that worked. */
  readonly p50LatencyMs?: number;
  readonly p95LatencyMs?: number;
}

export interface ModelHealth extends TryStats {
  readonly model: string;
}

export interface ProviderHealth extends TryStats {
  readonly name: ProviderName;
  /** Whether the gateway has an API key for it. */
  readonly configured: boolean;
  readonly breaker: {
    readonly state: BreakerState;
    readonly failures: number;
    readonly openedAt?: string;
    readonly lastError?: string;
  };
  readonly lastFailure?: {
    readonly at: string;
    readonly message: string;
    readonly httpStatus?: number;
  };
  /** Most tries first. */
  readonly models: readonly ModelHealth[];
}

export interface ProvidersReport {
  readonly days: number;
  readonly providers: readonly ProviderHealth[];
}

/** A pattern the gateway noticed in a session that is worth a look. */
export type IssueKind =
  | "tool_loop"
  | "tool_error_streak"
  | "runaway_turn"
  | "retry_storm"
  | "cut_off"
  | "context_near_limit"
  | "cache_drop"
  | "costly_session";

/** How much the issue costs: `serious` wastes money or breaks the run, `warning` may. */
export type IssueSeverity = "warning" | "serious";

export interface Issue {
  /** Stable for the same finding, so a list can key on it. */
  readonly id: string;
  readonly kind: IssueKind;
  readonly severity: IssueSeverity;
  readonly projectId: string;
  readonly sessionId: string;
  readonly sessionTitle: string;
  /** The turn it happened in, when it belongs to one. */
  readonly turn?: number;
  /** The call to open first. */
  readonly callId?: string;
  readonly at: string;
  /** One plain sentence with the numbers, such as "read_file ran 4 times with the same arguments". */
  readonly message: string;
}

/** When each pattern counts as an issue. Every project can change them. */
export interface IssueThresholds {
  /** Same tool with the same arguments this many times in one turn. */
  readonly toolLoopRepeats: number;
  /** This many tool results in a row that look like errors. */
  readonly toolErrorStreak: number;
  /** More model calls than this in one turn. */
  readonly runawayTurnCalls: number;
  /** This many failed tries (429, 5xx, timeouts) in one session. */
  readonly retryStormTries: number;
  /** Input above this share of the model's context window, from 0 to 1. */
  readonly contextShare: number;
  /** A session costing more than this many times the project's median session. */
  readonly costlySessionFactor: number;
}

/** When the gateway raises an alert. A rule left unset is off. */
export interface AlertRules {
  /** One session costing more than this, in US dollars. */
  readonly sessionCostUsd?: number;
  /** The project spending more than this in one day, in US dollars. */
  readonly dailyCostUsd?: number;
  /** The time zone whose calendar day `dailyCostUsd` counts, such as America/Sao_Paulo. */
  readonly timeZone: string;
  /** Each serious issue: tool loops, tool error streaks and runaway turns. */
  readonly seriousIssues: boolean;
  /** Each new alert is also sent here as a JSON POST. */
  readonly webhookUrl?: string;
}

export type AlertKind = "session_cost" | "daily_cost" | "serious_issue";

export interface Alert {
  /** Stable for the same finding, so it is raised once. */
  readonly id: string;
  readonly kind: AlertKind;
  readonly projectId: string;
  readonly sessionId?: string;
  readonly sessionTitle?: string;
  /** The issue behind a `serious_issue` alert. */
  readonly issueKind?: IssueKind;
  readonly callId?: string;
  readonly at: string;
  readonly message: string;
  readonly readAt?: string;
}

export interface AlertList {
  readonly alerts: readonly Alert[];
  readonly unread: number;
}

/** The settings the Settings screen edits; saved filters have their own routes. */
export type EditableSettings = Pick<ProjectSettings, "thresholds" | "retentionDays" | "alerts">;

/** A named set of session-list filters, kept with the project's settings. */
export interface SavedFilter {
  readonly id: string;
  readonly name: string;
  /** The session list's query string, like `q=timeout&errors=1`. */
  readonly query: string;
}

export interface ProjectSettings {
  readonly thresholds: IssueThresholds;
  /** Sessions whose last call is older than this are deleted, with their calls and bodies. */
  readonly retentionDays: number;
  readonly savedFilters: readonly SavedFilter[];
  readonly alerts: AlertRules;
}

export interface IssuesReport {
  readonly days: number;
  /** How many of each kind, including kinds with none, in a fixed order. */
  readonly counts: readonly { readonly kind: IssueKind; readonly count: number }[];
  /** Newest first. */
  readonly issues: readonly Issue[];
}

export type LiveEventType = "call.started" | "call.recorded" | "step.recorded" | "alert.raised";

/** Sent over the live stream so a dashboard page can reload when its data changes. */
export interface LiveEvent {
  /** `<boot>:<n>`: a gateway restart starts a new boot, so old ids can't be resumed. */
  readonly id: string;
  readonly type: LiveEventType;
  readonly projectId: string;
  readonly sessionId: string;
  /** The call, the reported step for `step.recorded`, or the alert for `alert.raised`. */
  readonly itemId: string;
  readonly at: string;
}
