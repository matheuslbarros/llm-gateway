import type { CallDetail, Page, SessionDetail, SessionSummary } from "@llm-gateway/shared";
import { type Request, type Response, Router } from "express";
import { z } from "zod";
import { HttpError } from "../errors.ts";
import type { SessionRecord, Store } from "../repos/types.ts";
import { savePrice } from "../services/prices.ts";
import { createProject, toProjectSummary } from "../services/projects.ts";

const createProjectSchema = z.object({ name: z.string().trim().min(1).max(80) });

const listSessionsSchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.string().optional(),
});

const priceSchema = z.object({
  model: z.string().trim().min(1),
  inputPerMillion: z.number().min(0),
  cachedInputPerMillion: z.number().min(0).optional(),
  cacheWritePerMillion: z.number().min(0).optional(),
  outputPerMillion: z.number().min(0),
  effectiveFrom: z.iso.date().optional(),
});

function toSessionSummary({ key: _key, ...session }: SessionRecord): SessionSummary {
  return session;
}

function param(req: Request, name: string): string {
  const value = req.params[name];
  if (typeof value !== "string") throw new HttpError(400, `Missing ${name}.`);
  return value;
}

/** The read API the dashboard uses, plus creating projects and setting prices. */
export function apiRouter(store: Store): Router {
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
      const { limit, before } = listSessionsSchema.parse(req.query);
      const sessions = await store.sessions.listByProject(projectId, {
        limit,
        ...(before ? { before } : {}),
      });
      const last = sessions.at(-1);
      const page: Page<SessionSummary> = {
        items: sessions.map(toSessionSummary),
        ...(sessions.length === limit && last ? { nextCursor: last.lastAt } : {}),
      };
      res.json(page);
    },
  );

  router.get("/sessions/:sessionId", async function getSession(req: Request, res: Response) {
    const sessionId = param(req, "sessionId");
    const session = await store.sessions.findById(sessionId);
    if (!session) throw new HttpError(404, "No such session.");
    const [calls, toolSteps] = await Promise.all([
      store.calls.listBySession(sessionId),
      store.toolSteps.listBySession(sessionId),
    ]);
    const detail: SessionDetail = { session: toSessionSummary(session), calls, toolSteps };
    res.json(detail);
  });

  router.get("/calls/:callId", async function getCall(req: Request, res: Response) {
    const callId = param(req, "callId");
    const call = await store.calls.findById(callId);
    if (!call) throw new HttpError(404, "No such call.");
    const body = await store.bodies.findByCallId(callId);
    const detail: CallDetail = body ? { ...call, body } : call;
    res.json(detail);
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
    };
    const { pricedCalls } = await savePrice(store, price);
    res.json({ price, pricedCalls });
  });

  return router;
}
