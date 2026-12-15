import { Schema } from "mongoose";

/**
 * MongoDB schemas. Every document keeps the gateway's own id in `_id`, and times are ISO
 * strings so the same records work in the memory store and here.
 */
const options = { versionKey: false, minimize: false } as const;

const usage = new Schema(
  {
    inputTokens: Number,
    cachedInputTokens: Number,
    cacheWriteTokens: Number,
    outputTokens: Number,
    reasoningTokens: Number,
  },
  { _id: false },
);

const toolCall = new Schema({ id: String, name: String, arguments: String }, { _id: false });

export const projectSchema = new Schema(
  {
    _id: { type: String, required: true },
    name: { type: String, required: true },
    createdAt: { type: String, required: true },
    keyPrefix: { type: String, required: true },
    keyHash: { type: String, required: true, unique: true },
    settings: Schema.Types.Mixed,
  },
  options,
);

export const callSchema = new Schema(
  {
    _id: { type: String, required: true },
    projectId: { type: String, required: true },
    sessionId: { type: String, required: true },
    api: { type: String, required: true, enum: ["chat.completions", "responses", "messages"] },
    provider: { type: String, required: true },
    requestedModel: { type: String, default: "" },
    model: { type: String, default: "" },
    stream: { type: Boolean, required: true },
    status: { type: String, required: true, enum: ["ok", "error", "aborted"] },
    httpStatus: { type: Number, required: true },
    errorMessage: String,
    startedAt: { type: String, required: true },
    endedAt: { type: String, required: true },
    latencyMs: { type: Number, required: true },
    ttftMs: Number,
    turn: { type: Number, required: true },
    sequence: { type: Number, required: true },
    usage: usage,
    costUsd: Number,
    finishReason: String,
    messageCount: { type: Number, required: true },
    lastUserText: String,
    outputText: String,
    toolCalls: { type: [toolCall], default: [] },
    target: String,
    routeRule: String,
    attempts: { type: [Schema.Types.Mixed], default: undefined },
  },
  options,
);
callSchema.index({ sessionId: 1, sequence: 1 });
callSchema.index({ model: 1, costUsd: 1 });
callSchema.index({ projectId: 1, startedAt: 1 });
callSchema.index({ startedAt: 1 });

/** Full request and response bodies, kept apart so lists of calls stay small. */
export const bodySchema = new Schema(
  {
    _id: { type: String, required: true },
    request: Schema.Types.Mixed,
    response: Schema.Types.Mixed,
    input: Schema.Types.Mixed,
    output: Schema.Types.Mixed,
    upstream: Schema.Types.Mixed,
  },
  options,
);

/** A message that call bodies share by reference, stored once per project. */
export const messageSchema = new Schema(
  {
    _id: { type: String, required: true },
    projectId: { type: String, required: true },
    content: Schema.Types.Mixed,
    lastUsedAt: { type: String, required: true },
  },
  options,
);
messageSchema.index({ projectId: 1, lastUsedAt: 1 });

export const sessionSchema = new Schema(
  {
    _id: { type: String, required: true },
    projectId: { type: String, required: true },
    key: { type: String, required: true },
    source: { type: String, required: true, enum: ["header", "cache_key", "inferred"] },
    title: { type: String, default: "" },
    firstAt: { type: String, required: true },
    lastAt: { type: String, required: true },
    callCount: { type: Number, default: 0 },
    turnCount: { type: Number, default: 0 },
    errorCount: { type: Number, default: 0 },
    toolStepCount: { type: Number, default: 0 },
    inputTokens: { type: Number, default: 0 },
    cachedInputTokens: { type: Number, default: 0 },
    outputTokens: { type: Number, default: 0 },
    costUsd: { type: Number, default: 0 },
    unpricedCallCount: { type: Number, default: 0 },
    models: { type: [String], default: [] },
  },
  options,
);
sessionSchema.index({ projectId: 1, lastAt: -1 });

export const toolStepSchema = new Schema(
  {
    _id: { type: String, required: true },
    projectId: { type: String, required: true },
    sessionId: { type: String, required: true },
    toolCallId: { type: String, required: true },
    name: { type: String, required: true },
    arguments: { type: String, default: "" },
    turn: { type: Number, required: true },
    requestedByCallId: { type: String, required: true },
    resolvedByCallId: String,
    startedAt: { type: String, required: true },
    endedAt: String,
    durationMs: Number,
    result: String,
    looksLikeError: { type: Boolean, default: false },
    timing: String,
    reportedError: String,
  },
  options,
);
toolStepSchema.index({ sessionId: 1, toolCallId: 1 });

export const stepEventSchema = new Schema(
  {
    _id: { type: String, required: true },
    projectId: { type: String, required: true },
    sessionId: { type: String, required: true },
    kind: { type: String, enum: ["tool", "step"], required: true },
    name: { type: String, required: true },
    toolCallId: String,
    startedAt: { type: String, required: true },
    endedAt: { type: String, required: true },
    durationMs: { type: Number, required: true },
    status: { type: String, enum: ["ok", "error"], required: true },
    error: String,
    attributes: Schema.Types.Mixed,
    receivedAt: { type: String, required: true },
  },
  options,
);
stepEventSchema.index({ sessionId: 1, startedAt: 1 });

export const alertSchema = new Schema(
  {
    _id: { type: String, required: true },
    kind: { type: String, enum: ["session_cost", "daily_cost", "serious_issue"], required: true },
    projectId: { type: String, required: true },
    sessionId: String,
    sessionTitle: String,
    issueKind: String,
    callId: String,
    at: { type: String, required: true },
    message: { type: String, required: true },
    readAt: String,
  },
  options,
);
alertSchema.index({ projectId: 1, at: -1 });
alertSchema.index({ at: -1 });

export const priceSchema = new Schema(
  {
    _id: { type: String, required: true },
    model: { type: String, required: true },
    inputPerMillion: { type: Number, required: true, min: 0 },
    cachedInputPerMillion: { type: Number, required: true, min: 0 },
    cacheWritePerMillion: { type: Number, required: true, min: 0 },
    outputPerMillion: { type: Number, required: true, min: 0 },
    effectiveFrom: { type: String, required: true },
    contextWindow: { type: Number, min: 1 },
  },
  options,
);
