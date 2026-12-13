import type { Request, Response } from "express";
import type { ApiFormat } from "../formats/types.ts";
import type { ProjectRecord } from "../repos/types.ts";
import { type ProxyDeps, proxyCall } from "../services/proxy.ts";

export function proxyHandler(deps: ProxyDeps, format: ApiFormat) {
  return async function proxy(req: Request, res: Response) {
    const project = res.locals.project as ProjectRecord;
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    await proxyCall(deps, format, project, req, raw, res);
  };
}
