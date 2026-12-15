import type { Alert, CallBody, ModelPrice, StepEvent, ToolStep } from "@llm-gateway/shared";
import type {
  CallRecord,
  MessageRecord,
  ProjectRecord,
  SessionCallUpdate,
  SessionQuery,
  SessionRecord,
  Store,
} from "./types.ts";

function matchesQuery(session: SessionRecord, query: SessionQuery): boolean {
  if (query.text) {
    const needle = query.text.toLowerCase();
    const found =
      session.title.toLowerCase().includes(needle) ||
      session.key.toLowerCase().includes(needle) ||
      (query.textMatchIds ?? []).includes(session.id);
    if (!found) return false;
  }
  if (
    query.model &&
    !session.models.some((m) => m.toLowerCase().includes(query.model?.toLowerCase() ?? ""))
  ) {
    return false;
  }
  if (query.hasErrors && session.errorCount === 0) return false;
  if (query.minCostUsd !== undefined && session.costUsd < query.minCostUsd) return false;
  return true;
}

/**
 * A store that keeps everything in memory and loses it on restart. Tests use it, and
 * `STORE=memory` runs the gateway without MongoDB.
 */
export function createMemoryStore(): Store {
  const projects = new Map<string, ProjectRecord>();
  const calls = new Map<string, CallRecord>();
  const bodies = new Map<string, CallBody>();
  const sessions = new Map<string, SessionRecord>();
  const toolSteps = new Map<string, ToolStep>();
  const events = new Map<string, StepEvent>();
  const messages = new Map<string, MessageRecord>();
  const alerts = new Map<string, Alert>();
  const prices = new Map<string, ModelPrice>();

  function byTimeDesc<T>(items: T[], time: (item: T) => string): T[] {
    return items.sort((a, b) => time(b).localeCompare(time(a)));
  }

  return {
    projects: {
      async create(project) {
        projects.set(project.id, project);
      },
      async findById(id) {
        return projects.get(id);
      },
      async findByKeyHash(keyHash) {
        return [...projects.values()].find((p) => p.keyHash === keyHash);
      },
      async list() {
        return byTimeDesc([...projects.values()], (p) => p.createdAt);
      },
      async updateSettings(id, settings) {
        const project = projects.get(id);
        if (project) projects.set(id, { ...project, settings });
      },
    },
    calls: {
      async findSessionIdsByText(projectId, text, limit) {
        const needle = text.toLowerCase();
        const ids: string[] = [];
        for (const call of byTimeDesc(
          [...calls.values()].filter((c) => c.projectId === projectId),
          (c) => c.startedAt,
        )) {
          const haystack = `${call.lastUserText ?? ""}\n${call.outputText ?? ""}`.toLowerCase();
          if (haystack.includes(needle) && !ids.includes(call.sessionId)) ids.push(call.sessionId);
          if (ids.length >= limit) break;
        }
        return ids;
      },
      async insert(call) {
        calls.set(call.id, call);
      },
      async findById(id) {
        return calls.get(id);
      },
      async listBySession(sessionId) {
        return [...calls.values()]
          .filter((c) => c.sessionId === sessionId)
          .sort((a, b) => a.sequence - b.sequence);
      },
      async findLast(sessionId) {
        return [...calls.values()]
          .filter((c) => c.sessionId === sessionId)
          .sort((a, b) => b.sequence - a.sequence)[0];
      },
      async listUnpriced(modelPrefix) {
        return [...calls.values()].filter(
          (c) =>
            c.costUsd === undefined &&
            c.usage !== undefined &&
            (c.model.startsWith(modelPrefix) || c.requestedModel.startsWith(modelPrefix)),
        );
      },
      async setCost(id, costUsd) {
        const call = calls.get(id);
        if (call) calls.set(id, { ...call, costUsd });
      },
      async listSince(since, projectId) {
        return [...calls.values()]
          .filter((c) => c.startedAt >= since && (!projectId || c.projectId === projectId))
          .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
      },
      async listBySessions(sessionIds) {
        const wanted = new Set(sessionIds);
        return [...calls.values()]
          .filter((c) => wanted.has(c.sessionId))
          .sort((a, b) => a.sequence - b.sequence);
      },
      async deleteBySessions(sessionIds) {
        const wanted = new Set(sessionIds);
        const ids = [...calls.values()].filter((c) => wanted.has(c.sessionId)).map((c) => c.id);
        for (const id of ids) calls.delete(id);
        return ids;
      },
    },
    bodies: {
      async insert(body) {
        bodies.set(body.callId, body);
      },
      async findByCallId(callId) {
        return bodies.get(callId);
      },
      async deleteByCallIds(callIds) {
        for (const id of callIds) bodies.delete(id);
      },
    },
    messages: {
      async upsertMany(list) {
        for (const message of list) {
          const known = messages.get(message.id);
          if (!known || known.lastUsedAt < message.lastUsedAt) {
            messages.set(
              message.id,
              known ? { ...known, lastUsedAt: message.lastUsedAt } : message,
            );
          }
        }
      },
      async findMany(ids) {
        const found = new Map<string, unknown>();
        for (const id of ids) {
          const message = messages.get(id);
          if (message) found.set(id, message.content);
        }
        return found;
      },
      async deleteUnusedBefore(projectId, before) {
        let deleted = 0;
        for (const message of [...messages.values()]) {
          if (message.projectId === projectId && message.lastUsedAt < before) {
            messages.delete(message.id);
            deleted += 1;
          }
        }
        return deleted;
      },
    },
    sessions: {
      async findById(id) {
        return sessions.get(id);
      },
      async listByProject(projectId, { limit, before, query }) {
        const matching = [...sessions.values()].filter(
          (s) =>
            s.projectId === projectId &&
            (before === undefined || s.lastAt < before) &&
            (query === undefined || matchesQuery(s, query)),
        );
        return byTimeDesc(matching, (s) => s.lastAt).slice(0, limit);
      },
      async applyCall(update: SessionCallUpdate) {
        const current = sessions.get(update.sessionId);
        const base: SessionRecord = current ?? {
          id: update.sessionId,
          projectId: update.projectId,
          key: update.key,
          source: update.source,
          title: update.title,
          firstAt: update.at,
          lastAt: update.at,
          callCount: 0,
          turnCount: 0,
          errorCount: 0,
          toolStepCount: 0,
          inputTokens: 0,
          cachedInputTokens: 0,
          outputTokens: 0,
          costUsd: 0,
          unpricedCallCount: 0,
          models: [],
        };
        sessions.set(update.sessionId, {
          ...base,
          title: base.title || update.title,
          firstAt: [update.at, base.firstAt].sort()[0] ?? update.at,
          lastAt: [update.at, base.lastAt].sort().at(-1) ?? update.at,
          callCount: base.callCount + 1,
          turnCount: Math.max(base.turnCount, update.turn),
          errorCount: base.errorCount + (update.isError ? 1 : 0),
          toolStepCount: base.toolStepCount + update.newToolSteps,
          inputTokens: base.inputTokens + update.inputTokens,
          cachedInputTokens: base.cachedInputTokens + update.cachedInputTokens,
          outputTokens: base.outputTokens + update.outputTokens,
          costUsd: base.costUsd + update.costUsd,
          unpricedCallCount: base.unpricedCallCount + (update.unpriced ? 1 : 0),
          models:
            update.model && !base.models.includes(update.model)
              ? [...base.models, update.model]
              : base.models,
        });
      },
      async addCost(id, costUsd, pricedCalls) {
        const session = sessions.get(id);
        if (!session) return;
        sessions.set(id, {
          ...session,
          costUsd: session.costUsd + costUsd,
          unpricedCallCount: Math.max(0, session.unpricedCallCount - pricedCalls),
        });
      },
      async listActiveSince(projectId, since, limit) {
        const matching = [...sessions.values()].filter(
          (s) => s.projectId === projectId && s.lastAt >= since,
        );
        return byTimeDesc(matching, (s) => s.lastAt).slice(0, limit);
      },
      async listEndedBefore(projectId, before, limit) {
        return [...sessions.values()]
          .filter((s) => s.projectId === projectId && s.lastAt < before)
          .sort((a, b) => a.lastAt.localeCompare(b.lastAt))
          .slice(0, limit)
          .map((s) => s.id);
      },
      async deleteMany(ids) {
        for (const id of ids) sessions.delete(id);
      },
      async oldestFirstAt(projectId) {
        let oldest: string | undefined;
        for (const s of sessions.values()) {
          if (s.projectId === projectId && (!oldest || s.firstAt < oldest)) oldest = s.firstAt;
        }
        return oldest;
      },
    },
    toolSteps: {
      async insertMany(steps) {
        for (const step of steps) toolSteps.set(step.id, step);
      },
      async findOpen(sessionId, toolCallIds) {
        return [...toolSteps.values()].filter(
          (s) =>
            s.sessionId === sessionId &&
            s.resolvedByCallId === undefined &&
            toolCallIds.includes(s.toolCallId),
        );
      },
      async resolve(id, patch) {
        const step = toolSteps.get(id);
        if (step) toolSteps.set(id, { ...step, ...patch });
      },
      async listBySession(sessionId) {
        return [...toolSteps.values()]
          .filter((s) => s.sessionId === sessionId)
          .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
      },
      async listBySessions(sessionIds) {
        const wanted = new Set(sessionIds);
        return [...toolSteps.values()]
          .filter((s) => wanted.has(s.sessionId))
          .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
      },
      async deleteBySessions(sessionIds) {
        const wanted = new Set(sessionIds);
        for (const step of [...toolSteps.values()]) {
          if (wanted.has(step.sessionId)) toolSteps.delete(step.id);
        }
      },
    },
    events: {
      async insertMany(list) {
        for (const event of list) events.set(event.id, event);
      },
      async listBySessions(sessionIds) {
        const wanted = new Set(sessionIds);
        return [...events.values()]
          .filter((e) => wanted.has(e.sessionId))
          .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
      },
      async deleteBySessions(sessionIds) {
        const wanted = new Set(sessionIds);
        for (const event of [...events.values()]) {
          if (wanted.has(event.sessionId)) events.delete(event.id);
        }
      },
    },
    alerts: {
      async insertIfNew(alert) {
        if (alerts.has(alert.id)) return false;
        alerts.set(alert.id, alert);
        return true;
      },
      async list({ projectId, unreadOnly, limit }) {
        return byTimeDesc(
          [...alerts.values()].filter(
            (a) => (!projectId || a.projectId === projectId) && (!unreadOnly || !a.readAt),
          ),
          (a) => a.at,
        ).slice(0, limit);
      },
      async countUnread(projectId) {
        return [...alerts.values()].filter(
          (a) => (!projectId || a.projectId === projectId) && !a.readAt,
        ).length;
      },
      async markRead(at, { ids, projectId }) {
        const wanted = ids ? new Set(ids) : undefined;
        for (const alert of alerts.values()) {
          if (alert.readAt || (projectId && alert.projectId !== projectId)) continue;
          if (wanted && !wanted.has(alert.id)) continue;
          alerts.set(alert.id, { ...alert, readAt: at });
        }
      },
      async deleteBefore(projectId, before) {
        for (const alert of [...alerts.values()]) {
          if (alert.projectId === projectId && alert.at < before) alerts.delete(alert.id);
        }
      },
    },
    prices: {
      async list() {
        return [...prices.values()].sort((a, b) => a.model.localeCompare(b.model));
      },
      async upsert(price) {
        prices.set(`${price.model}@${price.effectiveFrom}`, price);
      },
    },
    async close() {},
  };
}
