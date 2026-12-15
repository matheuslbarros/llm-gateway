import type { IncomingMessage, ServerResponse } from "node:http";
import type { CallAttempt, CallStatus } from "@llm-gateway/shared";
import { HttpError } from "../errors.ts";
import { createSseParser, type SseEvent } from "../formats/sse.ts";
import type { ApiFormat, ParsedRequest, StreamAssembler } from "../formats/types.ts";
import { asRecord, asString } from "../formats/types.ts";
import type { ThinkingCache } from "../providers/anthropic-translate.ts";
import {
  type ProviderConfig,
  planUpstream,
  type Target,
  targetName,
  type UpstreamPlan,
} from "../providers/index.ts";
import type { ProjectRecord } from "../repos/types.ts";
import { newId } from "./keys.ts";
import type { Recorder } from "./recorder.ts";
import {
  type Breakers,
  backoffMs,
  isRetryableStatus,
  type ReliabilitySettings,
  retryAfterMs,
} from "./reliability.ts";
import { type Routes, resolveRoute } from "./routing.ts";
import { identifySession } from "./session-key.ts";

export interface ProxyDeps {
  readonly providers: readonly ProviderConfig[];
  readonly routes: Routes;
  readonly reliability: ReliabilitySettings;
  readonly breakers: Breakers;
  readonly thinkingCache: ThinkingCache;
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

interface FinishFields {
  readonly status: CallStatus;
  readonly httpStatus: number;
  readonly responseBody: unknown;
  readonly upstream?: { readonly request: unknown; readonly response: unknown };
  readonly errorMessage?: string;
  readonly ttftMs?: number;
}

type Finish = (target: Target, fields: FinishFields) => void;

/** The try that answered: a success, or an error retrying won't fix. */
interface Answer {
  readonly target: Target;
  readonly plan: UpstreamPlan;
  readonly response: Response;
}

/** The last failure, used when no try answered. */
interface Failure {
  readonly target: Target;
  readonly httpStatus: number;
  readonly message: string;
  readonly body?: unknown;
  readonly retryAfter?: string;
}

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

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // Keep the raw text: some errors come back as plain text or HTML.
    return text;
  }
}

function errorText(body: unknown, fallback: string): string {
  return asString(asRecord(asRecord(body)?.error)?.message) ?? fallback;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (ms <= 0 || signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * Sends one call to a provider and records it. The route gives the providers to try in order;
 * each gets a first try plus retries for rate limits, server errors, timeouts and broken
 * connections, with backoff. Errors retrying won't fix, such as a bad request, go straight to
 * the client. Fallback happens only before the answer starts: once a stream's headers arrive,
 * the call stays with that provider.
 *
 * A streamed answer goes to the client chunk by chunk while a parser rebuilds the full answer
 * for the record. If the client hangs up, the upstream request is cancelled and the call is
 * recorded as aborted.
 */
export async function proxyCall(
  deps: ProxyDeps,
  format: ApiFormat,
  project: ProjectRecord,
  req: IncomingMessage,
  rawBody: Buffer,
  res: ServerResponse,
): Promise<void> {
  const { recorder, reliability, breakers } = deps;
  const requestBody = parseBody(rawBody);
  const request: ParsedRequest = format.parseRequest(requestBody);
  const route = resolveRoute(request.model, format.api, deps.routes, deps.providers);
  const session = identifySession(project.id, headerValue(req, "x-gateway-session"), request);
  const callId = newId("call");
  const startedAt = new Date();
  const deadline = startedAt.getTime() + reliability.deadlineMs;
  const attempts: CallAttempt[] = [];

  const clientGone = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) clientGone.abort();
  });

  const finish: Finish = (target, fields) => {
    void recorder.record({
      callId,
      projectId: project.id,
      provider: target.provider,
      target: targetName(target),
      routeRule: route.rule,
      attempts,
      format,
      requestBody,
      request,
      session,
      startedAt,
      endedAt: new Date(),
      ...fields,
    });
  };

  res.setHeader("x-gateway-request-id", callId);
  res.setHeader("x-gateway-session-id", session.id);
  recorder.started({ projectId: project.id, sessionId: session.id, callId, at: startedAt });

  let answer: Answer | undefined;
  let failure: Failure | undefined;

  targets: for (const target of route.chain) {
    const provider = deps.providers.find((p) => p.name === target.provider);
    if (!provider) continue;
    if (!breakers.allow(target.provider)) {
      const message = `${target.provider} is skipped for now after repeated failures.`;
      attempts.push({
        provider: target.provider,
        model: target.model,
        startedAt: new Date().toISOString(),
        latencyMs: 0,
        outcome: "skipped_open",
        errorMessage: message,
      });
      failure ??= { target, httpStatus: 503, message };
      continue;
    }
    const plan = planUpstream(
      provider,
      format,
      requestBody,
      rawBody,
      target.model,
      req,
      deps.thinkingCache,
    );

    for (let tryIndex = 0; tryIndex <= reliability.retryMax; tryIndex += 1) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break targets;
      const limitMs = Math.min(reliability.attemptTimeoutMs, remaining);
      const tryStart = Date.now();
      const timeout = new AbortController();
      const timer = setTimeout(() => timeout.abort(), limitMs);
      const base = {
        provider: target.provider,
        model: target.model,
        startedAt: new Date(tryStart).toISOString(),
      };

      let response: Response | undefined;
      let networkError: string | undefined;
      try {
        response = await fetch(plan.url, {
          method: "POST",
          headers: plan.headers,
          body: plan.body,
          signal: AbortSignal.any([clientGone.signal, timeout.signal]),
        });
      } catch (error) {
        networkError = error instanceof Error ? error.message : String(error);
      } finally {
        clearTimeout(timer);
      }

      if (clientGone.signal.aborted) {
        finish(target, {
          status: "aborted",
          httpStatus: 499,
          responseBody: undefined,
          errorMessage: "The client closed the connection before the provider answered.",
        });
        return;
      }

      if (response && (response.ok || !isRetryableStatus(response.status))) {
        // An error retrying won't fix still means the provider is up: the request is the problem.
        breakers.success(target.provider);
        attempts.push({
          ...base,
          latencyMs: Date.now() - tryStart,
          outcome: response.ok ? "ok" : "final_error",
          httpStatus: response.status,
        });
        answer = { target, plan, response };
        break targets;
      }

      let httpStatus: number;
      let message: string;
      let body: unknown;
      let retryAfter: string | undefined;
      if (response) {
        body = parseJson(await response.text().catch(() => ""));
        httpStatus = response.status;
        message = errorText(body, `${target.provider} answered ${response.status}.`);
        retryAfter = response.headers.get("retry-after") ?? undefined;
      } else if (timeout.signal.aborted) {
        httpStatus = 504;
        message = `${target.provider} sent no answer within ${Math.round(limitMs / 1000)} s.`;
      } else {
        httpStatus = 502;
        message = `Could not reach ${target.provider}: ${networkError ?? "unknown error"}`;
      }
      breakers.failure(target.provider, message);
      failure = {
        target,
        httpStatus,
        message,
        ...(body !== undefined ? { body } : {}),
        ...(retryAfter ? { retryAfter } : {}),
      };

      const canRetry = tryIndex < reliability.retryMax && breakers.allow(target.provider);
      const wait = canRetry
        ? backoffMs(tryIndex, reliability, retryAfterMs(retryAfter ?? null))
        : undefined;
      attempts.push({
        ...base,
        latencyMs: Date.now() - tryStart,
        outcome: response
          ? "retryable_error"
          : timeout.signal.aborted
            ? "timeout"
            : "retryable_error",
        httpStatus,
        errorMessage: message,
        ...(wait !== undefined ? { waitMs: wait } : {}),
      });
      if (wait === undefined) break;
      if (Date.now() + wait >= deadline) break targets;
      await sleep(wait, clientGone.signal);
    }
  }

  res.setHeader("x-gateway-attempts", String(attempts.length));

  if (!answer) {
    const first = route.chain[0] as Target;
    const last: Failure = failure ?? {
      target: first,
      httpStatus: 504,
      message: "No provider answered before the deadline.",
    };
    const message =
      Date.now() >= deadline && failure
        ? `No provider answered within ${Math.round(reliability.deadlineMs / 1000)} s. Last error: ${last.message}`
        : last.message;
    res.setHeader("x-gateway-target", targetName(last.target));
    finish(last.target, {
      status: "error",
      httpStatus: last.httpStatus,
      responseBody: last.body,
      errorMessage: message,
    });
    res.statusCode = last.httpStatus;
    res.setHeader("content-type", "application/json");
    if (last.retryAfter) res.setHeader("retry-after", last.retryAfter);
    res.end(JSON.stringify(format.errorBody(message, "upstream_error")));
    return;
  }

  res.setHeader("x-gateway-target", targetName(answer.target));
  const includeUsage = asRecord(requestBody.stream_options)?.include_usage === true;
  await relay(answer, format, includeUsage, startedAt, res, clientGone.signal, finish);
}

/** Sends the chosen provider's answer to the client, translating it when needed, and records it. */
async function relay(
  answer: Answer,
  format: ApiFormat,
  includeUsage: boolean,
  startedAt: Date,
  res: ServerResponse,
  clientGone: AbortSignal,
  finish: Finish,
): Promise<void> {
  const { target, plan, response } = answer;
  const { translation, upstreamRequest } = plan;

  res.statusCode = response.status;
  if (!translation) {
    response.headers.forEach((value, name) => {
      if (!SKIPPED_RESPONSE_HEADERS.has(name)) res.setHeader(name, value);
    });
  }

  const contentType = response.headers.get("content-type") ?? "";
  const isStream = response.ok && contentType.includes("text/event-stream");

  if (!isStream) {
    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      if (!clientGone.aborted) throw error;
      finish(target, {
        status: "aborted",
        httpStatus: 499,
        responseBody: undefined,
        errorMessage: "The client closed the connection.",
      });
      return;
    }
    const upstreamBody = parseJson(text);
    let clientBody: unknown = upstreamBody;
    if (translation) {
      clientBody = response.ok
        ? translation.response(upstreamBody)
        : translation.error(upstreamBody, response.status);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(clientBody));
    } else {
      res.end(text);
    }
    const upstream = upstreamRequest
      ? { upstream: { request: upstreamRequest, response: upstreamBody } }
      : {};
    finish(target, {
      status: response.ok ? "ok" : "error",
      httpStatus: response.status,
      responseBody: clientBody,
      ...(response.ok
        ? {}
        : {
            errorMessage: errorText(
              upstreamBody,
              `${target.provider} answered ${response.status}.`,
            ),
          }),
      ...upstream,
    });
    return;
  }

  if (translation) {
    res.setHeader("content-type", "text/event-stream");
    res.setHeader("cache-control", "no-cache");
  }
  res.flushHeaders();
  const parser = createSseParser();
  const decoder = new TextDecoder();
  const translator = translation?.stream(includeUsage);
  const assembler: StreamAssembler | undefined = translator ? undefined : format.createAssembler();
  let ttftMs: number | undefined;
  let status: CallStatus = "ok";
  let errorMessage: string | undefined;

  function feed(events: SseEvent[]): void {
    for (const event of events) {
      if (translator) {
        const out = translator.push(event);
        if (out) res.write(out);
      } else {
        assembler?.push(event);
      }
      const sawOutput = translator ? translator.sawOutput : (assembler?.sawOutput ?? false);
      if (ttftMs === undefined && sawOutput) ttftMs = Date.now() - startedAt.getTime();
    }
  }

  try {
    if (response.body) {
      for await (const chunk of response.body) {
        // Without translation the client gets the provider's bytes as they are.
        if (!translator) res.write(chunk);
        feed(parser.push(decoder.decode(chunk, { stream: true })));
      }
    }
    feed(parser.push(decoder.decode()));
    feed(parser.flush());
    if (translator) res.write(translator.end());
    res.end();
  } catch (error) {
    if (clientGone.aborted) {
      status = "aborted";
      errorMessage = "The client closed the connection during the stream.";
    } else {
      status = "error";
      errorMessage = `The stream from ${target.provider} broke: ${String(error)}`;
      if (translator) res.write(translator.end());
      res.end();
    }
  }

  const result = translator?.result();
  finish(target, {
    status,
    httpStatus: status === "aborted" ? 499 : response.status,
    responseBody: result ? result.client : assembler?.result(),
    ...(result && upstreamRequest
      ? { upstream: { request: upstreamRequest, response: result.upstream } }
      : {}),
    ...(errorMessage ? { errorMessage } : {}),
    ...(ttftMs !== undefined ? { ttftMs } : {}),
  });
}
