import type {
  AlertList,
  CallDetail,
  Issue,
  IssuesReport,
  LiveEvent,
  Page,
  ProjectOverview,
  ProjectSettings,
  ProvidersReport,
  SavedFilter,
  SessionDetail,
  SessionSummary,
} from "@llm-gateway/shared";
import { type Request, type Response, Router } from "express";
import { z } from "zod";
import { HttpError } from "../errors.ts";
import type { ProviderConfig } from "../providers/index.ts";
import type { ProjectRecord, SessionQuery, SessionRecord, Store } from "../repos/types.ts";
import { unpackBody } from "../services/body-store.ts";
import { mergeToolEvents } from "../services/events.ts";
import {
  costlySessions,
  countByKind,
  DEFAULT_SETTINGS,
  detectSessionIssues,
  projectSettings,
} from "../services/issues.ts";
import { newId } from "../services/keys.ts";
import type { LiveFeed } from "../services/live.ts";
import { savePrice } from "../services/prices.ts";
import { createProject, toProjectSummary } from "../services/projects.ts";
import type { Breakers } from "../services/reliability.ts";
import { buildOverview, buildProviderHealth, isTimeZone, rangeStart } from "../services/stats.ts";

const createProjectSchema = z.object({ name: z.string().trim().min(1).max(80) });

const listSessionsSchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.string().optional(),
  q: z.string().trim().max(200).optional(),
  model: z.string().trim().max(200).optional(),
  errors: z.enum(["1", "true"]).optional(),
  minCost: z.coerce.number().min(0).optional(),
});

/** Sessions whose messages match a search, at most; titles and keys match beyond this. */
const TEXT_MATCH_LIMIT = 500;

const savedFilterSchema = z.object({
  name: z.string().trim().min(1).max(60),
  query: z.string().trim().max(500),
});

const MAX_SAVED_FILTERS = 20;

const daysSchema = z.coerce.number().int().min(1).max(90).default(7);

const overviewSchema = z.object({
  days: daysSchema,
  tz: z
    .string()
    .default("UTC")
    .refine(isTimeZone, { message: "tz must be a time zone such as America/Sao_Paulo." }),
});

const providersSchema = z.object({ days: daysSchema, projectId: z.string().optional() });

const issuesSchema = z.object({ days: daysSchema });

const liveSchema = z.object({
  projectId: z.string().optional(),
  sessionId: z.string().optional(),
  lastEventId: z.string().optional(),
});

/** A comment line now and then keeps proxies from closing a quiet stream. */
const LIVE_HEARTBEAT_MS = 15_000;

const settingsSchema = z.object({
  thresholds: z.object({
    toolLoopRepeats: z.number().int().min(2).max(100),
    toolErrorStreak: z.number().int().min(2).max(100),
    runawayTurnCalls: z.number().int().min(2).max(1000),
    retryStormTries: z.number().int().min(1).max(1000),
    contextShare: z.number().gt(0).max(1),
    costlySessionFactor: z.number().gt(1).max(100),
  }),
  retentionDays: z.number().int().min(1).max(3650),
  alerts: z
    .object({
      sessionCostUsd: z.number().positive().max(1_000_000).optional(),
      dailyCostUsd: z.number().positive().max(1_000_000).optional(),
      timeZone: z.string().refine(isTimeZone, "Unknown time zone."),
      seriousIssues: z.boolean(),
      webhookUrl: z
        .url({ protocol: /^https?$/ })
        .max(2000)
        .optional(),
    })
    .optional(),
});

const alertListSchema = z.object({
  projectId: z.string().optional(),
  unread: z
    .enum(["1", "true"])
    .optional()
    .transform((value) => value !== undefined),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const markReadSchema = z.object({
  ids: z.array(z.string()).max(500).optional(),
  projectId: z.string().optional(),
});

/** Sessions the Issues screen checks at most, newest first. */
const ISSUE_SESSION_LIMIT = 500;

export interface ApiDeps {
  readonly store: Store;
  readonly providers: readonly ProviderConfig[];
  readonly breakers: Breakers;
  readonly live: LiveFeed;
}

const priceSchema = z.object({
  model: z.string().trim().min(1),
  inputPerMillion: z.number().min(0),
  cachedInputPerMillion: z.number().min(0).optional(),
  cacheWritePerMillion: z.number().min(0).optional(),
  outputPerMillion: z.number().min(0),
  effectiveFrom: z.iso.date().optional(),
  contextWindow: z.number().int().min(1).optional(),
});

function toSessionSummary({ key: _key, ...session }: SessionRecord): SessionSummary {
  return session;
}

function settingsOf(project: ProjectRecord): ProjectSettings {
  return projectSettings(project);
}

function param(req: Request, name: string): string {
  const value = req.params[name];
  if (typeof value !== "string") throw new HttpError(400, `Missing ${name}.`);
  return value;
}

/** The read API the dashboard uses, plus creating projects and setting prices. */
export function apiRouter({ store, providers, breakers, live }: ApiDeps): Router {
  const router = Router();

  router.get("/projects", async function listProjects(_req: Request, res: Response) {
    const projects = await store.projects.list();
    res.json(projects.map(toProjectSummary));
  });

  router.post("/projects", async function postProject(req: Request, res: Response) {
    const { name } = createProjectSchema.parse(req.body);
    res.status(201).json(await createProject(store, name));
  });

  router.get(
    "/projects/:projectId/sessions",
    async function listSessions(req: Request, res: Response) {
      const projectId = param(req, "projectId");
      if (!(await store.projects.findById(projectId))) throw new HttpError(404, "No such project.");
      const { limit, before, q, model, errors, minCost } = listSessionsSchema.parse(req.query);
      const query: SessionQuery = {
        ...(q ? { text: q } : {}),
        ...(q
          ? { textMatchIds: await store.calls.findSessionIdsByText(projectId, q, TEXT_MATCH_LIMIT) }
          : {}),
        ...(model ? { model } : {}),
        ...(errors ? { hasErrors: true } : {}),
        ...(minCost !== undefined ? { minCostUsd: minCost } : {}),
      };
      const sessions = await store.sessions.listByProject(projectId, {
        limit,
        ...(before ? { before } : {}),
        query,
      });
      const last = sessions.at(-1);
      const page: Page<SessionSummary> = {
        items: sessions.map(toSessionSummary),
        ...(sessions.length === limit && last ? { nextCursor: last.lastAt } : {}),
      };
      res.json(page);
    },
  );

  router.get(
    "/projects/:projectId/overview",
    async function getOverview(req: Request, res: Response) {
      const projectId = param(req, "projectId");
      if (!(await store.projects.findById(projectId))) throw new HttpError(404, "No such project.");
      const { days, tz } = overviewSchema.parse(req.query);
      const now = new Date();
      const calls = await store.calls.listSince(rangeStart(days, now), projectId);
      const overview: ProjectOverview = buildOverview(calls, { days, timeZone: tz, now });
      res.json(overview);
    },
  );

  async function findProject(req: Request): Promise<ProjectRecord> {
    const project = await store.projects.findById(param(req, "projectId"));
    if (!project) throw new HttpError(404, "No such project.");
    return project;
  }

  router.get("/projects/:projectId/issues", async function getIssues(req: Request, res: Response) {
    const project = await findProject(req);
    const { days } = issuesSchema.parse(req.query);
    const { thresholds } = settingsOf(project);
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    const sessions = await store.sessions.listActiveSince(project.id, since, ISSUE_SESSION_LIMIT);
    const ids = sessions.map((s) => s.id);
    const [calls, recordedSteps, events, prices] = await Promise.all([
      store.calls.listBySessions(ids),
      store.toolSteps.listBySessions(ids),
      store.events.listBySessions(ids),
      store.prices.list(),
    ]);
    const { steps } = mergeToolEvents(recordedSteps, events);
    const issues: Issue[] = [
      ...sessions.flatMap((session) =>
        detectSessionIssues(
          {
            session,
            calls: calls.filter((c) => c.sessionId === session.id),
            toolSteps: steps.filter((s) => s.sessionId === session.id),
          },
          thresholds,
          prices,
        ),
      ),
      ...costlySessions(sessions.map(toSessionSummary), thresholds),
    ]
      .filter((issue) => issue.at >= since)
      .sort((a, b) => b.at.localeCompare(a.at));
    const report: IssuesReport = { days, counts: countByKind(issues), issues };
    res.json(report);
  });

  router.get(
    "/projects/:projectId/settings",
    async function getSettings(req: Request, res: Response) {
      res.json(settingsOf(await findProject(req)));
    },
  );

  router.put(
    "/projects/:projectId/settings",
    async function putSettings(req: Request, res: Response) {
      const project = await findProject(req);
      const settings: ProjectSettings = {
        ...settingsOf(project),
        ...settingsSchema.parse(req.body),
      };
      await store.projects.updateSettings(project.id, settings);
      res.json(settings);
    },
  );

  router.post(
    "/projects/:projectId/filters",
    async function saveFilter(req: Request, res: Response) {
      const project = await findProject(req);
      const input = savedFilterSchema.parse(req.body);
      const current = settingsOf(project);
      const others = current.savedFilters.filter((f) => f.name !== input.name);
      if (others.length >= MAX_SAVED_FILTERS) {
        throw new HttpError(400, `Keep at most ${MAX_SAVED_FILTERS} saved filters.`);
      }
      const filter: SavedFilter = { id: newId("flt"), ...input };
      await store.projects.updateSettings(project.id, {
        ...current,
        savedFilters: [...others, filter],
      });
      res.status(201).json(filter);
    },
  );

  router.delete(
    "/projects/:projectId/filters/:filterId",
    async function deleteFilter(req: Request, res: Response) {
      const project = await findProject(req);
      const current = settingsOf(project);
      const filterId = param(req, "filterId");
      await store.projects.updateSettings(project.id, {
        ...current,
        savedFilters: current.savedFilters.filter((f) => f.id !== filterId),
      });
      res.status(204).end();
    },
  );

  router.get("/providers", async function getProviders(req: Request, res: Response) {
    const { days, projectId } = providersSchema.parse(req.query);
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    const calls = await store.calls.listSince(since, projectId);
    const report: ProvidersReport = {
      days,
      providers: buildProviderHealth(calls, providers, breakers.status()),
    };
    res.json(report);
  });

  /**
   * Server-sent events for the dashboard: one event when a call starts and one when it is
   * recorded. Resumes from `Last-Event-ID`, or sends `reset` when what was missed is gone.
   */
  router.get("/live", function liveStream(req: Request, res: Response) {
    const query = liveSchema.parse(req.query);
    const lastEventId = req.header("last-event-id") ?? query.lastEventId;
    const wanted = (event: LiveEvent) =>
      (!query.projectId || event.projectId === query.projectId) &&
      (!query.sessionId || event.sessionId === query.sessionId);
    const send = (event: LiveEvent) => {
      if (wanted(event)) {
        res.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      }
    };

    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.write("retry: 2000\n\n");
    if (lastEventId) {
      const missed = live.since(lastEventId);
      if (missed) for (const event of missed) send(event);
      else res.write(`event: reset\ndata: {}\n\n`);
    }
    const unsubscribe = live.subscribe(send);
    const heartbeat = setInterval(() => res.write(": ping\n\n"), LIVE_HEARTBEAT_MS);
    req.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  router.get("/sessions/:sessionId", async function getSession(req: Request, res: Response) {
    const sessionId = param(req, "sessionId");
    const session = await store.sessions.findById(sessionId);
    if (!session) throw new HttpError(404, "No such session.");
    const [calls, recordedSteps, reported, project, prices] = await Promise.all([
      store.calls.listBySession(sessionId),
      store.toolSteps.listBySession(sessionId),
      store.events.listBySessions([sessionId]),
      store.projects.findById(session.projectId),
      store.prices.list(),
    ]);
    const { steps: toolSteps, events } = mergeToolEvents(recordedSteps, reported);
    const thresholds = project ? settingsOf(project).thresholds : DEFAULT_SETTINGS.thresholds;
    const issues = detectSessionIssues({ session, calls, toolSteps }, thresholds, prices);
    const detail: SessionDetail = {
      session: toSessionSummary(session),
      calls,
      toolSteps,
      events,
      issues,
    };
    res.json(detail);
  });

  router.get("/calls/:callId", async function getCall(req: Request, res: Response) {
    const callId = param(req, "callId");
    const call = await store.calls.findById(callId);
    if (!call) throw new HttpError(404, "No such call.");
    const stored = await store.bodies.findByCallId(callId);
    const body = stored ? await unpackBody(store, stored) : undefined;
    const detail: CallDetail = body ? { ...call, body } : call;
    res.json(detail);
  });

  router.get("/alerts", async function listAlerts(req: Request, res: Response) {
    const { projectId, unread, limit } = alertListSchema.parse(req.query);
    const list: AlertList = {
      alerts: await store.alerts.list({
        ...(projectId ? { projectId } : {}),
        unreadOnly: unread,
        limit,
      }),
      unread: await store.alerts.countUnread(projectId),
    };
    res.json(list);
  });

  router.post("/alerts/read", async function markAlertsRead(req: Request, res: Response) {
    const { ids, projectId } = markReadSchema.parse(req.body);
    await store.alerts.markRead(new Date().toISOString(), {
      ...(ids ? { ids } : {}),
      ...(projectId ? { projectId } : {}),
    });
    res.status(204).end();
  });

  router.get("/prices", async function listPrices(_req: Request, res: Response) {
    res.json(await store.prices.list());
  });

  router.put("/prices", async function putPrice(req: Request, res: Response) {
    const input = priceSchema.parse(req.body);
    const price = {
      model: input.model,
      inputPerMillion: input.inputPerMillion,
      cachedInputPerMillion: input.cachedInputPerMillion ?? input.inputPerMillion,
      cacheWritePerMillion: input.cacheWritePerMillion ?? input.inputPerMillion,
      outputPerMillion: input.outputPerMillion,
      effectiveFrom: input.effectiveFrom ?? "2000-01-01",
      ...(input.contextWindow ? { contextWindow: input.contextWindow } : {}),
    };
    const { pricedCalls } = await savePrice(store, price);
    res.json({ price, pricedCalls });
  });

  return router;
}
