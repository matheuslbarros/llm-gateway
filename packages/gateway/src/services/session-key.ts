import { createHash } from "node:crypto";
import type { SessionSource } from "@llm-gateway/shared";
import type { ParsedRequest } from "../formats/types.ts";

export interface SessionIdentity {
  readonly id: string;
  readonly key: string;
  readonly source: SessionSource;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Finds which session a call belongs to.
 *
 * 1. The `x-gateway-session` header, when the client sends one.
 * 2. The request's `prompt_cache_key`. The agent harness sets one per session, so its calls group
 *    correctly with no code change. An app that uses one cache key for everything would end up
 *    with one big session; it should send the header.
 * 3. A hash of the system prompt and the first user message. Two conversations that start the
 *    same way share a session, and a provider-side compaction that drops the first message
 *    starts a new one.
 */
export function identifySession(
  projectId: string,
  header: string | undefined,
  request: ParsedRequest,
): SessionIdentity {
  let source: SessionSource;
  let key: string;
  if (header?.trim()) {
    source = "header";
    key = header.trim().slice(0, 200);
  } else if (request.cacheKey) {
    source = "cache_key";
    key = request.cacheKey;
  } else {
    source = "inferred";
    const system = request.messages
      .filter((m) => m.role === "system")
      .map((m) => m.text)
      .join("\n");
    const firstUser = request.messages.find((m) => m.role === "user")?.text ?? "";
    key = `auto_${sha256(`${system}\u0000${firstUser}`).slice(0, 24)}`;
  }
  return { id: sessionIdFor(projectId, source, key), key, source };
}

/** The session's id, the same for every call and event that names the same session. */
export function sessionIdFor(projectId: string, source: SessionSource, key: string): string {
  return `ses_${sha256(`${projectId}\u0000${source}\u0000${key}`).slice(0, 24)}`;
}

/** A short title for the session list, from the first user message. */
export function sessionTitle(request: ParsedRequest): string {
  const text = request.messages.find((m) => m.role === "user")?.text ?? "";
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > 80 ? `${oneLine.slice(0, 79)}…` : oneLine;
}
