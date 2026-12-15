import type {
  Alert,
  CallBody,
  CallSummary,
  ModelPrice,
  ProjectSettings,
  ProjectSummary,
  SessionSummary,
  StepEvent,
  ToolStep,
} from "@llm-gateway/shared";

export interface ProjectRecord extends ProjectSummary {
  /** sha256 of the project key; the key itself is shown once and never stored. */
  readonly keyHash: string;
  /** Missing until someone changes them: the defaults apply. */
  /** Projects saved before a setting existed lack it, so read through `projectSettings`. */
  readonly settings?: Partial<ProjectSettings>;
}

/** A call as stored. Dates are ISO strings, which sort correctly as text. */
export type CallRecord = CallSummary;

export interface SessionRecord extends SessionSummary {
  /** The value the session was found by: header value, cache key or hash. */
  readonly key: string;
}

/** What one recorded call adds to its session. */
export interface SessionCallUpdate {
  readonly sessionId: string;
  readonly projectId: string;
  readonly key: string;
  readonly source: SessionSummary["source"];
  readonly title: string;
  readonly at: string;
  readonly turn: number;
  readonly model: string;
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
  readonly unpriced: boolean;
  readonly isError: boolean;
  readonly newToolSteps: number;
}

export interface ListOptions {
  readonly limit: number;
  /** Return items older than this ISO time. */
  readonly before?: string;
}

/** Filters for the session list. Every one given must match. */
export interface SessionQuery {
  /** Matches the title or the session key, ignoring case, or a session listed in `textMatchIds`. */
  readonly text?: string;
  /** Sessions whose calls' messages matched the text. */
  readonly textMatchIds?: readonly string[];
  readonly model?: string;
  readonly hasErrors?: boolean;
  readonly minCostUsd?: number;
}

export interface ProjectRepo {
  create(project: ProjectRecord): Promise<void>;
  findById(id: string): Promise<ProjectRecord | undefined>;
  findByKeyHash(keyHash: string): Promise<ProjectRecord | undefined>;
  list(): Promise<ProjectRecord[]>;
  updateSettings(id: string, settings: ProjectSettings): Promise<void>;
}

export interface CallRepo {
  insert(call: CallRecord): Promise<void>;
  findById(id: string): Promise<CallRecord | undefined>;
  listBySession(sessionId: string): Promise<CallRecord[]>;
  /** The session's most recent call by sequence. */
  findLast(sessionId: string): Promise<CallRecord | undefined>;
  /** Calls with usage but no cost whose model or requested model starts with the prefix. */
  listUnpriced(modelPrefix: string): Promise<CallRecord[]>;
  setCost(id: string, costUsd: number): Promise<void>;
  /**
   * Calls started at or after `since`, for charts. Leaves out the message texts, which charts
   * don't need. With no project, every project's calls.
   */
  listSince(since: string, projectId?: string): Promise<CallRecord[]>;
  /**
   * Ids of the project's sessions with a call whose last user message or answer contains the
   * text, ignoring case. At most `limit`, newest first.
   */
  findSessionIdsByText(projectId: string, text: string, limit: number): Promise<string[]>;
  /** Calls of these sessions by sequence, without message texts, for the issue checks. */
  listBySessions(sessionIds: readonly string[]): Promise<CallRecord[]>;
  /** Deletes the sessions' calls and returns their ids, so their bodies can go too. */
  deleteBySessions(sessionIds: readonly string[]): Promise<string[]>;
}

export interface BodyRepo {
  insert(body: CallBody): Promise<void>;
  findByCallId(callId: string): Promise<CallBody | undefined>;
  deleteByCallIds(callIds: readonly string[]): Promise<void>;
}

/** A message stored once per project and shared by every call body that repeats it. */
export interface MessageRecord {
  readonly id: string;
  readonly projectId: string;
  readonly content: unknown;
  readonly lastUsedAt: string;
}

export interface MessageRepo {
  /** Adds new messages and moves `lastUsedAt` forward on ones already stored. */
  upsertMany(messages: readonly MessageRecord[]): Promise<void>;
  findMany(ids: readonly string[]): Promise<Map<string, unknown>>;
  /** Deletes messages no call has used since `before`. Returns how many went. */
  deleteUnusedBefore(projectId: string, before: string): Promise<number>;
}

export interface SessionRepo {
  findById(id: string): Promise<SessionRecord | undefined>;
  listByProject(
    projectId: string,
    options: ListOptions & { readonly query?: SessionQuery },
  ): Promise<SessionRecord[]>;
  /** Creates the session on its first call, then adds each call's numbers to the totals. */
  applyCall(update: SessionCallUpdate): Promise<void>;
  addCost(id: string, costUsd: number, pricedCalls: number): Promise<void>;
  /** Sessions with a call at or after `since`, newest first, at most `limit`. */
  listActiveSince(projectId: string, since: string, limit: number): Promise<SessionRecord[]>;
  /** Ids of sessions whose last call is before `before`, oldest first. */
  listEndedBefore(projectId: string, before: string, limit: number): Promise<string[]>;
  deleteMany(ids: readonly string[]): Promise<void>;
  /** When the project's oldest kept session started, if it has any. */
  oldestFirstAt(projectId: string): Promise<string | undefined>;
}

export interface ToolStepRepo {
  insertMany(steps: readonly ToolStep[]): Promise<void>;
  /** Steps in a session that wait for a result, for the given tool call ids. */
  findOpen(sessionId: string, toolCallIds: readonly string[]): Promise<ToolStep[]>;
  resolve(
    id: string,
    patch: Pick<
      ToolStep,
      "resolvedByCallId" | "endedAt" | "durationMs" | "result" | "looksLikeError"
    >,
  ): Promise<void>;
  listBySession(sessionId: string): Promise<ToolStep[]>;
  /** Steps of these sessions by start time. */
  listBySessions(sessionIds: readonly string[]): Promise<ToolStep[]>;
  deleteBySessions(sessionIds: readonly string[]): Promise<void>;
}

export interface EventRepo {
  insertMany(events: readonly StepEvent[]): Promise<void>;
  /** Events of these sessions by start time. */
  listBySessions(sessionIds: readonly string[]): Promise<StepEvent[]>;
  deleteBySessions(sessionIds: readonly string[]): Promise<void>;
}

export interface AlertListOptions {
  /** One project, or every project when unset. */
  readonly projectId?: string;
  readonly unreadOnly?: boolean;
  readonly limit: number;
}

export interface AlertRepo {
  /** Stores the alert unless one with its id exists. True when it was new. */
  insertIfNew(alert: Alert): Promise<boolean>;
  /** Newest first. */
  list(options: AlertListOptions): Promise<Alert[]>;
  countUnread(projectId?: string): Promise<number>;
  /** Marks these alerts read, or every unread alert (of one project) when `ids` is unset. */
  markRead(at: string, options: { ids?: readonly string[]; projectId?: string }): Promise<void>;
  deleteBefore(projectId: string, before: string): Promise<void>;
}

export interface PriceRepo {
  list(): Promise<ModelPrice[]>;
  upsert(price: ModelPrice): Promise<void>;
}

/** Every repository the gateway needs, so a store can be swapped as one piece. */
export interface Store {
  readonly projects: ProjectRepo;
  readonly calls: CallRepo;
  readonly bodies: BodyRepo;
  readonly messages: MessageRepo;
  readonly sessions: SessionRepo;
  readonly toolSteps: ToolStepRepo;
  readonly events: EventRepo;
  readonly alerts: AlertRepo;
  readonly prices: PriceRepo;
  close(): Promise<void>;
}
