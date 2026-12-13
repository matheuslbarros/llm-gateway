import express, { type NextFunction, type Request, type Response } from "express";
import { ZodError } from "zod";
import { apiRouter } from "./controllers/api.ts";
import { proxyHandler } from "./controllers/proxy.ts";
import { HttpError, openAiError } from "./errors.ts";
import { chatCompletions } from "./formats/chat-completions.ts";
import { responses } from "./formats/responses.ts";
import { requireAdminToken, requireProjectKey } from "./middleware/auth.ts";
import type { Store } from "./repos/types.ts";
import type { Upstream } from "./services/proxy.ts";
import type { Recorder } from "./services/recorder.ts";

export interface AppDeps {
  readonly store: Store;
  readonly recorder: Recorder;
  readonly upstream: Upstream;
  readonly storeName: string;
  readonly adminToken?: string;
  readonly maxBodyMb?: number;
}

export function createApp(deps: AppDeps): express.Express {
  const app = express();
  app.disable("x-powered-by");
  const proxyDeps = { upstream: deps.upstream, recorder: deps.recorder };
  // The proxy keeps the raw bytes so it can forward exactly what the client sent.
  const rawBody = express.raw({ type: () => true, limit: `${deps.maxBodyMb ?? 20}mb` });
  const projectKey = requireProjectKey(deps.store);

  app.get("/health", function health(_req: Request, res: Response) {
    res.json({ status: "ok", store: deps.storeName, upstream: deps.upstream.name });
  });

  for (const format of [chatCompletions, responses]) {
    app.post(`/v1${format.path}`, projectKey, rawBody, proxyHandler(proxyDeps, format));
  }
  app.use("/v1", function unknownRoute(req: Request) {
    throw new HttpError(
      404,
      `The gateway doesn't serve ${req.method} /v1${req.path} yet. It serves POST /v1/chat/completions and POST /v1/responses.`,
      "invalid_request_error",
    );
  });

  app.use("/api", requireAdminToken(deps.adminToken), express.json(), apiRouter(deps.store));

  app.use(function handleError(error: unknown, _req: Request, res: Response, _next: NextFunction) {
    if (res.headersSent) {
      res.end();
      return;
    }
    if (error instanceof HttpError) {
      res.status(error.status).json(openAiError(error.message, error.type));
      return;
    }
    if (error instanceof ZodError) {
      const message = error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`);
      res.status(400).json(openAiError(message.join("; "), "invalid_request_error"));
      return;
    }
    const status = (error as { status?: number }).status;
    if (status === 413 || status === 400) {
      res
        .status(status)
        .json(openAiError(String((error as Error).message), "invalid_request_error"));
      return;
    }
    console.error(error);
    res.status(500).json(openAiError("The gateway hit an unexpected error."));
  });

  return app;
}
