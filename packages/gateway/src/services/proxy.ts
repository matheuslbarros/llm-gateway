import type { IncomingMessage, ServerResponse } from "node:http";
import type { CallStatus } from "@llm-gateway/shared";
import { HttpError, openAiError } from "../errors.ts";
import { createSseParser } from "../formats/sse.ts";
import type { ApiFormat, ParsedRequest } from "../formats/types.ts";
import { asRecord, asString } from "../formats/types.ts";
import type { ProjectRecord } from "../repos/types.ts";
import { newId } from "./keys.ts";
import type { Recorder } from "./recorder.ts";
import { identifySession } from "./session-key.ts";

export interface Upstream {
  readonly name: string;
  readonly baseUrl: string;
  readonly apiKey?: string;
}

export interface ProxyDeps {
  readonly upstream: Upstream;
  readonly recorder: Recorder;
}

/** Response headers that describe the connection or the encoding, which fetch already undid. */
const SKIPPED_RESPONSE_HEADERS = new Set([
  "connection",
  "content-encoding",
  "content-length",
  "keep-alive",
  "transfer-encoding",
]);

function headerValue(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

function parseBody(raw: Buffer): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch {
    throw new HttpError(400, "The request body is not valid JSON.", "invalid_request_error");
  }
  const body = asRecord(parsed);
  if (!body)
    throw new HttpError(400, "The request body must be a JSON object.", "invalid_request_error");
  return body;
}

function errorText(body: unknown, fallback: string): string {
  return asString(asRecord(asRecord(body)?.error)?.message) ?? fallback;
}

/**
 * Forwards one call to the provider and records it. A streamed answer goes to the client chunk
 * by chunk, unchanged, while a parser rebuilds the full answer for the record. If the client
 * hangs up, the upstream request is cancelled and the call is recorded as aborted.
 */
export async function proxyCall(
  deps: ProxyDeps,
  format: ApiFormat,
  project: ProjectRecord,
  req: IncomingMessage,
  rawBody: Buffer,
  res: ServerResponse,
): Promise<void> {
  const { upstream, recorder } = deps;
  if (!upstream.apiKey) {
    throw new HttpError(
      500,
      `The gateway has no API key for ${upstream.name}. Set OPENAI_API_KEY.`,
    );
  }
  const requestBody = parseBody(rawBody);
  const request: ParsedRequest = format.parseRequest(requestBody);
  const session = identifySession(project.id, headerValue(req, "x-gateway-session"), request);
  const callId = newId("call");
  const startedAt = new Date();

  const changed = format.prepareUpstreamBody(requestBody);
  const upstreamBody = changed ? JSON.stringify(changed) : rawBody;

  const abort = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) abort.abort();
  });

  function finish(fields: {
    status: CallStatus;
    httpStatus: number;
    responseBody: unknown;
    errorMessage?: string;
    ttftMs?: number;
  }): void {
    void recorder.record({
      callId,
      projectId: project.id,
      provider: upstream.name,
      format,
      requestBody,
      request,
      session,
      startedAt,
      endedAt: new Date(),
      ...fields,
    });
  }

  res.setHeader("x-gateway-request-id", callId);
  res.setHeader("x-gateway-session-id", session.id);

  let upstreamResponse: Response;
  try {
    upstreamResponse = await fetch(`${upstream.baseUrl.replace(/\/$/, "")}${format.path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: headerValue(req, "accept") ?? "application/json",
        authorization: `Bearer ${upstream.apiKey}`,
      },
      body: upstreamBody,
      signal: abort.signal,
    });
  } catch (error) {
    const aborted = abort.signal.aborted;
    const message = aborted
      ? "The client closed the connection before the provider answered."
      : `Could not reach ${upstream.name}: ${String(error)}`;
    finish({
      status: aborted ? "aborted" : "error",
      httpStatus: aborted ? 499 : 502,
      responseBody: undefined,
      errorMessage: message,
    });
    if (!aborted) {
      res.statusCode = 502;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(openAiError(message, "upstream_unreachable")));
    }
    return;
  }

  res.statusCode = upstreamResponse.status;
  upstreamResponse.headers.forEach((value, name) => {
    if (!SKIPPED_RESPONSE_HEADERS.has(name)) res.setHeader(name, value);
  });

  const contentType = upstreamResponse.headers.get("content-type") ?? "";
  const isStream = upstreamResponse.ok && contentType.includes("text/event-stream");

  if (!isStream) {
    const text = await readText(upstreamResponse, abort.signal);
    if (text === undefined) {
      finish({
        status: "aborted",
        httpStatus: 499,
        responseBody: undefined,
        errorMessage: "The client closed the connection.",
      });
      return;
    }
    res.end(text);
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // Keep the raw text: some errors come back as plain text or HTML.
    }
    if (upstreamResponse.ok) {
      finish({ status: "ok", httpStatus: upstreamResponse.status, responseBody: body });
    } else {
      finish({
        status: "error",
        httpStatus: upstreamResponse.status,
        responseBody: body,
        errorMessage: errorText(body, `${upstream.name} answered ${upstreamResponse.status}.`),
      });
    }
    return;
  }

  res.flushHeaders();
  const parser = createSseParser();
  const assembler = format.createAssembler();
  const decoder = new TextDecoder();
  let ttftMs: number | undefined;
  let status: CallStatus = "ok";
  let errorMessage: string | undefined;

  function feed(events: ReturnType<typeof parser.push>): void {
    for (const event of events) {
      assembler.push(event);
      if (ttftMs === undefined && assembler.sawOutput) ttftMs = Date.now() - startedAt.getTime();
    }
  }

  try {
    if (upstreamResponse.body) {
      for await (const chunk of upstreamResponse.body) {
        res.write(chunk);
        feed(parser.push(decoder.decode(chunk, { stream: true })));
      }
    }
    feed(parser.push(decoder.decode()));
    feed(parser.flush());
    res.end();
  } catch (error) {
    if (abort.signal.aborted) {
      status = "aborted";
      errorMessage = "The client closed the connection during the stream.";
    } else {
      status = "error";
      errorMessage = `The stream from ${upstream.name} broke: ${String(error)}`;
      res.end();
    }
  }
  finish({
    status,
    httpStatus: status === "aborted" ? 499 : upstreamResponse.status,
    responseBody: assembler.result(),
    ...(errorMessage ? { errorMessage } : {}),
    ...(ttftMs !== undefined ? { ttftMs } : {}),
  });
}

async function readText(response: Response, signal: AbortSignal): Promise<string | undefined> {
  try {
    return await response.text();
  } catch (error) {
    if (signal.aborted) return undefined;
    throw error;
  }
}
