import type { NextFunction, Request, Response } from "express";
import { HttpError } from "../errors.ts";
import type { ProjectRecord, Store } from "../repos/types.ts";
import { findProjectByKey } from "../services/projects.ts";

function bearer(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) return undefined;
  return header.slice("Bearer ".length).trim();
}

function apiKeyHeader(req: Request): string | undefined {
  const value = req.headers["x-api-key"];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Lets a call through only with a project key, and puts the project on `res.locals`. OpenAI
 * clients send it as a bearer token; Anthropic clients send it as `x-api-key`.
 */
export function requireProjectKey(store: Store) {
  return async function projectKeyAuth(req: Request, res: Response, next: NextFunction) {
    const key = bearer(req) ?? apiKeyHeader(req);
    const project = key ? await findProjectByKey(store, key) : undefined;
    if (!project) {
      throw new HttpError(
        401,
        "Send a project key as `Authorization: Bearer gw_...` or `x-api-key: gw_...`. Create one with `npm run project:create`.",
        "invalid_api_key",
      );
    }
    res.locals.project = project satisfies ProjectRecord;
    next();
  };
}

/** Guards the dashboard's read API when ADMIN_TOKEN is set. */
export function requireAdminToken(adminToken: string | undefined) {
  return function adminAuth(req: Request, _res: Response, next: NextFunction) {
    if (adminToken && bearer(req) !== adminToken) {
      throw new HttpError(401, "Send the admin token as `Authorization: Bearer <ADMIN_TOKEN>`.");
    }
    next();
  };
}
