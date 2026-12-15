import type { Alert, CallBody, ModelPrice, StepEvent, ToolStep } from "@llm-gateway/shared";
import mongoose, { type Connection } from "mongoose";
import type { CallRecord, ProjectRecord, SessionRecord, Store } from "../types.ts";
import {
  alertSchema,
  bodySchema,
  callSchema,
  messageSchema,
  priceSchema,
  projectSchema,
  sessionSchema,
  stepEventSchema,
  toolStepSchema,
} from "./schemas.ts";

/** Turns a lean document into a record: `_id` becomes `id` (or goes, for bodies). */
function fromDoc<T>(doc: unknown, idField: string | undefined = "id"): T {
  const { _id, ...rest } = doc as { _id: string } & Record<string, unknown>;
  return (idField ? { [idField]: _id, ...rest } : rest) as T;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function toDoc(record: object, idField = "id"): Record<string, unknown> {
  const { [idField]: id, ...rest } = record as Record<string, unknown>;
  return { _id: id, ...rest };
}

export function createModels(connection: Connection) {
  return {
    Project: connection.model("Project", projectSchema, "projects"),
    Call: connection.model("Call", callSchema, "calls"),
    Body: connection.model("Body", bodySchema, "bodies"),
    Message: connection.model("Message", messageSchema, "messages"),
    Session: connection.model("Session", sessionSchema, "sessions"),
    ToolStep: connection.model("ToolStep", toolStepSchema, "tool_steps"),
    StepEvent: connection.model("StepEvent", stepEventSchema, "step_events"),
    Price: connection.model("Price", priceSchema, "prices"),
    Alert: connection.model("Alert", alertSchema, "alerts"),
  };
}

export async function createMongoStore(uri: string): Promise<Store> {
  const connection = await mongoose.createConnection(uri).asPromise();
  const m = createModels(connection);
  await Promise.all(Object.values(m).map((model) => model.syncIndexes()));

  return {
    projects: {
      async create(project) {
        await m.Project.create(toDoc(project));
      },
      async findById(id) {
        const doc = await m.Project.findById(id).lean();
        return doc ? fromDoc<ProjectRecord>(doc) : undefined;
      },
      async findByKeyHash(keyHash) {
        const doc = await m.Project.findOne({ keyHash }).lean();
        return doc ? fromDoc<ProjectRecord>(doc) : undefined;
      },
      async list() {
        const docs = await m.Project.find().sort({ createdAt: -1 }).lean();
        return docs.map((doc) => fromDoc<ProjectRecord>(doc));
      },
      async updateSettings(id, settings) {
        await m.Project.updateOne({ _id: id }, { $set: { settings } });
      },
    },
    calls: {
      async findSessionIdsByText(projectId, text, limit) {
        const pattern = new RegExp(escapeRegExp(text), "i");
        const docs = await m.Call.find({
          projectId,
          $or: [{ lastUserText: pattern }, { outputText: pattern }],
        })
          .sort({ startedAt: -1 })
          .select("sessionId")
          .limit(limit * 20)
          .lean();
        return [...new Set(docs.map((doc) => String(doc.sessionId)))].slice(0, limit);
      },
      async insert(call) {
        await m.Call.create(toDoc(call));
      },
      async findById(id) {
        const doc = await m.Call.findById(id).lean();
        return doc ? fromDoc<CallRecord>(doc) : undefined;
      },
      async listBySession(sessionId) {
        const docs = await m.Call.find({ sessionId }).sort({ sequence: 1 }).lean();
        return docs.map((doc) => fromDoc<CallRecord>(doc));
      },
      async findLast(sessionId) {
        const doc = await m.Call.findOne({ sessionId }).sort({ sequence: -1 }).lean();
        return doc ? fromDoc<CallRecord>(doc) : undefined;
      },
      async listUnpriced(modelPrefix) {
        const startsWith = new RegExp(`^${modelPrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
        const docs = await m.Call.find({
          $or: [{ model: startsWith }, { requestedModel: startsWith }],
          costUsd: { $exists: false },
          usage: { $exists: true },
        }).lean();
        return docs.map((doc) => fromDoc<CallRecord>(doc));
      },
      async setCost(id, costUsd) {
        await m.Call.updateOne({ _id: id }, { $set: { costUsd } });
      },
      async listSince(since, projectId) {
        const docs = await m.Call.find({
          startedAt: { $gte: since },
          ...(projectId ? { projectId } : {}),
        })
          .select("-lastUserText -outputText")
          .sort({ startedAt: 1 })
          .lean();
        return docs.map((doc) => fromDoc<CallRecord>(doc));
      },
      async listBySessions(sessionIds) {
        const docs = await m.Call.find({ sessionId: { $in: [...sessionIds] } })
          .select("-lastUserText -outputText")
          .sort({ sequence: 1 })
          .lean();
        return docs.map((doc) => fromDoc<CallRecord>(doc));
      },
      async deleteBySessions(sessionIds) {
        const filter = { sessionId: { $in: [...sessionIds] } };
        const docs = await m.Call.find(filter).select("_id").lean();
        await m.Call.deleteMany(filter);
        return docs.map((doc) => String(doc._id));
      },
    },
    bodies: {
      async insert(body) {
        await m.Body.create(toDoc(body, "callId"));
      },
      async findByCallId(callId) {
        const doc = await m.Body.findById(callId).lean();
        return doc ? fromDoc<CallBody>(doc, "callId") : undefined;
      },
      async deleteByCallIds(callIds) {
        if (callIds.length > 0) await m.Body.deleteMany({ _id: { $in: [...callIds] } });
      },
    },
    messages: {
      async upsertMany(list) {
        if (list.length === 0) return;
        await m.Message.bulkWrite(
          list.map((message) => ({
            updateOne: {
              filter: { _id: message.id },
              update: {
                $setOnInsert: { projectId: message.projectId, content: message.content },
                $max: { lastUsedAt: message.lastUsedAt },
              },
              upsert: true,
            },
          })),
          { ordered: false },
        );
      },
      async findMany(ids) {
        const found = new Map<string, unknown>();
        if (ids.length === 0) return found;
        const docs = await m.Message.find({ _id: { $in: [...ids] } })
          .select("content")
          .lean();
        for (const doc of docs) found.set(String(doc._id), doc.content);
        return found;
      },
      async deleteUnusedBefore(projectId, before) {
        const result = await m.Message.deleteMany({ projectId, lastUsedAt: { $lt: before } });
        return result.deletedCount;
      },
    },
    sessions: {
      async findById(id) {
        const doc = await m.Session.findById(id).lean();
        return doc ? fromDoc<SessionRecord>(doc) : undefined;
      },
      async listByProject(projectId, { limit, before, query }) {
        const filter: Record<string, unknown> = { projectId };
        if (before) filter.lastAt = { $lt: before };
        if (query?.text) {
          const pattern = new RegExp(escapeRegExp(query.text), "i");
          filter.$or = [
            { title: pattern },
            { key: pattern },
            { _id: { $in: [...(query.textMatchIds ?? [])] } },
          ];
        }
        if (query?.model) filter.models = new RegExp(escapeRegExp(query.model), "i");
        if (query?.hasErrors) filter.errorCount = { $gt: 0 };
        if (query?.minCostUsd !== undefined) filter.costUsd = { $gte: query.minCostUsd };
        const docs = await m.Session.find(filter).sort({ lastAt: -1 }).limit(limit).lean();
        return docs.map((doc) => fromDoc<SessionRecord>(doc));
      },
      async applyCall(update) {
        await m.Session.updateOne(
          { _id: update.sessionId },
          {
            $setOnInsert: {
              projectId: update.projectId,
              key: update.key,
              source: update.source,
              title: update.title,
            },
            $min: { firstAt: update.at },
            $max: { lastAt: update.at, turnCount: update.turn },
            $inc: {
              callCount: 1,
              errorCount: update.isError ? 1 : 0,
              toolStepCount: update.newToolSteps,
              inputTokens: update.inputTokens,
              cachedInputTokens: update.cachedInputTokens,
              outputTokens: update.outputTokens,
              costUsd: update.costUsd,
              unpricedCallCount: update.unpriced ? 1 : 0,
            },
            ...(update.model ? { $addToSet: { models: update.model } } : {}),
          },
          { upsert: true },
        );
      },
      async addCost(id, costUsd, pricedCalls) {
        await m.Session.updateOne(
          { _id: id },
          { $inc: { costUsd, unpricedCallCount: -pricedCalls } },
        );
      },
      async listActiveSince(projectId, since, limit) {
        const docs = await m.Session.find({ projectId, lastAt: { $gte: since } })
          .sort({ lastAt: -1 })
          .limit(limit)
          .lean();
        return docs.map((doc) => fromDoc<SessionRecord>(doc));
      },
      async listEndedBefore(projectId, before, limit) {
        const docs = await m.Session.find({ projectId, lastAt: { $lt: before } })
          .select("_id")
          .sort({ lastAt: 1 })
          .limit(limit)
          .lean();
        return docs.map((doc) => String(doc._id));
      },
      async deleteMany(ids) {
        if (ids.length > 0) await m.Session.deleteMany({ _id: { $in: [...ids] } });
      },
      async oldestFirstAt(projectId) {
        const doc = await m.Session.findOne({ projectId })
          .sort({ firstAt: 1 })
          .select("firstAt")
          .lean();
        return doc?.firstAt;
      },
    },
    toolSteps: {
      async insertMany(steps) {
        if (steps.length > 0) await m.ToolStep.insertMany(steps.map((step) => toDoc(step)));
      },
      async findOpen(sessionId, toolCallIds) {
        const docs = await m.ToolStep.find({
          sessionId,
          toolCallId: { $in: [...toolCallIds] },
          resolvedByCallId: { $exists: false },
        }).lean();
        return docs.map((doc) => fromDoc<ToolStep>(doc));
      },
      async resolve(id, patch) {
        await m.ToolStep.updateOne({ _id: id }, { $set: patch });
      },
      async listBySession(sessionId) {
        const docs = await m.ToolStep.find({ sessionId }).sort({ startedAt: 1 }).lean();
        return docs.map((doc) => fromDoc<ToolStep>(doc));
      },
      async listBySessions(sessionIds) {
        const docs = await m.ToolStep.find({ sessionId: { $in: [...sessionIds] } })
          .sort({ startedAt: 1 })
          .lean();
        return docs.map((doc) => fromDoc<ToolStep>(doc));
      },
      async deleteBySessions(sessionIds) {
        if (sessionIds.length > 0) {
          await m.ToolStep.deleteMany({ sessionId: { $in: [...sessionIds] } });
        }
      },
    },
    events: {
      async insertMany(list) {
        if (list.length > 0) await m.StepEvent.insertMany(list.map((event) => toDoc(event)));
      },
      async listBySessions(sessionIds) {
        const docs = await m.StepEvent.find({ sessionId: { $in: [...sessionIds] } })
          .sort({ startedAt: 1 })
          .lean();
        return docs.map((doc) => fromDoc<StepEvent>(doc));
      },
      async deleteBySessions(sessionIds) {
        if (sessionIds.length > 0) {
          await m.StepEvent.deleteMany({ sessionId: { $in: [...sessionIds] } });
        }
      },
    },
    alerts: {
      async insertIfNew(alert) {
        const { id, ...rest } = alert;
        const result = await m.Alert.updateOne(
          { _id: id },
          { $setOnInsert: rest },
          { upsert: true },
        );
        return result.upsertedCount === 1;
      },
      async list({ projectId, unreadOnly, limit }) {
        const filter: Record<string, unknown> = {};
        if (projectId) filter.projectId = projectId;
        if (unreadOnly) filter.readAt = { $exists: false };
        const docs = await m.Alert.find(filter).sort({ at: -1 }).limit(limit).lean();
        return docs.map((doc) => fromDoc<Alert>(doc));
      },
      async countUnread(projectId) {
        return m.Alert.countDocuments({
          ...(projectId ? { projectId } : {}),
          readAt: { $exists: false },
        });
      },
      async markRead(at, { ids, projectId }) {
        await m.Alert.updateMany(
          {
            readAt: { $exists: false },
            ...(projectId ? { projectId } : {}),
            ...(ids ? { _id: { $in: [...ids] } } : {}),
          },
          { $set: { readAt: at } },
        );
      },
      async deleteBefore(projectId, before) {
        await m.Alert.deleteMany({ projectId, at: { $lt: before } });
      },
    },
    prices: {
      async list() {
        const docs = await m.Price.find().sort({ model: 1, effectiveFrom: 1 }).lean();
        return docs.map((doc) => fromDoc<ModelPrice>(doc, undefined));
      },
      async upsert(price) {
        const id = `${price.model}@${price.effectiveFrom}`;
        await m.Price.replaceOne({ _id: id }, { _id: id, ...price }, { upsert: true });
      },
    },
    async close() {
      await connection.close();
    },
  };
}
