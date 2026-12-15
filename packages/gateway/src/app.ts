import express, { type NextFunction, type Request, type Response } from "express";
import { ZodError } from "zod";
import { apiRouter } from "./controllers/api.ts";
import { proxyHandler } from "./controllers/proxy.ts";
import { HttpError, openAiError } from "./errors.ts";
import { chatCompletions } from "./formats/chat-completions.ts";
import { anthropicError, messages } from "./formats/messages.ts";
import { responses } from "./formats/responses.ts";
import { requireAdminToken, requireProjectKey } from "./middleware/auth.ts";
import { createThinkingCache } from "./providers/anthropic-translate.ts";
import type { ProviderConfig } from "./providers/index.ts";
import type { ProjectRecord, Store } from "./repos/types.ts";
import { eventsBodySchema, recordEvents } from "./services/events.ts";
import type { Recorder } from "./services/recorder.ts";
import {
  type Breakers,
  createBreakers,
  DEFAULT_RELIABILITY,
  type ReliabilitySettings,
} from "./services/reliability.ts";
import { DEFAULT_ROUTES, type Routes } from "./services/routing.ts";

export interface AppDeps {
  readonly store: Store;
  readonly recorder: Recorder;
  readonly providers: readonly ProviderConfig[];
  readonly routes?: Routes;
  readonly reliability?: ReliabilitySettings;
  /** Shared with the dashboard API so it can show each provider's breaker. */
  readonly breakers?: Breakers;
  readonly storeName: string;
  readonly adminToken?: string;
  readonly maxBodyMb?: number;
}

export function createApp(deps: AppDeps): express.Express {
  const app = express();
  app.disable("x-powered-by");
  const reliability = deps.reliability ?? DEFAULT_RELIABILITY;
  const breakers = deps.breakers ?? createBreakers(reliability);
  const proxyDeps = {
    providers: deps.providers,
    routes: deps.routes ?? DEFAULT_ROUTES,
    reliability,
    breakers,
    thinkingCache: createThinkingCache(),
    recorder: deps.recorder,
  };
  // The proxy keeps the raw bytes so it can forward exactly what the client sent.
  const rawBody = express.raw({ type: () => true, limit: `${deps.maxBodyMb ?? 20}mb` });
  const projectKey = requireProjectKey(deps.store);

  app.get("/health", function health(_req: Request, res: Response) {
    res.json({
      status: "ok",
      store: deps.storeName,
      providers: deps.providers.map((p) => ({ name: p.name, configured: Boolean(p.apiKey) })),
    });
  });

  for (const format of [chatCompletions, responses, messages]) {
    app.post(`/v1${format.path}`, projectKey, rawBody, proxyHandler(proxyDeps, format));
  }
  app.post(
    "/v1/events",
    projectKey,
    express.json({ limit: "1mb" }),
    async function postEvents(req: Request, res: Response) {
      const project = res.locals.project as ProjectRecord;
      const body = eventsBodySchema.parse(req.body);
      const events = await recordEvents(deps.store, deps.recorder.live, project.id, body);
      res.status(202).json({ accepted: events.length, sessionId: events[0]?.sessionId });
    },
  );
  app.use("/v1", function unknownRoute(req: Request) {
    throw new HttpError(
      404,
      `The gateway doesn't serve ${req.method} /v1${req.path} yet. It serves POST /v1/chat/completions, /v1/responses, /v1/messages and /v1/events.`,
      "invalid_request_error",
    );
  });

  app.use(
    "/api",
    requireAdminToken(deps.adminToken),
    express.json(),
    apiRouter({
      store: deps.store,
      providers: deps.providers,
      breakers,
      live: deps.recorder.live,
    }),
  );

  app.use(function handleError(error: unknown, req: Request, res: Response, _next: NextFunction) {
    if (res.headersSent) {
      res.end();
      return;
    }
    // Anthropic clients read errors in Anthropic's shape.
    const shape = req.originalUrl.startsWith("/v1/messages") ? anthropicError : openAiError;
    if (error instanceof HttpError) {
      res.status(error.status).json(shape(error.message, error.type));
      return;
    }
    if (error instanceof ZodError) {
      const message = error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`);
      res.status(400).json(shape(message.join("; "), "invalid_request_error"));
      return;
    }
    const status = (error as { status?: number }).status;
    if (status === 413 || status === 400) {
      res.status(status).json(shape(String((error as Error).message), "invalid_request_error"));
      return;
    }
    console.error(error);
    res.status(500).json(shape("The gateway hit an unexpected error."));
  });

  return app;
}
