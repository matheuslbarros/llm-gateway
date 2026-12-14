import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import {
  backoffMs,
  createBreakers,
  DEFAULT_RELIABILITY,
  retryAfterMs,
} from "../src/services/reliability.ts";
import { parseRoutes, resolveRoute } from "../src/services/routing.ts";
import { startGateway, type TestGateway } from "./helpers.ts";

let gateway: TestGateway | undefined;

afterEach(async () => {
  await gateway?.close();
  gateway = undefined;
});

const chat = { model: "gpt-test", messages: [{ role: "user", content: "hi" }] };

function post(g: TestGateway, body: Record<string, unknown> = chat) {
  return request(g.app)
    .post("/v1/chat/completions")
    .set("authorization", `Bearer ${g.key}`)
    .send(body);
}

async function lastCall(g: TestGateway) {
  await g.recorder.idle();
  const sessions = await g.store.sessions.listByProject(g.project.id, { limit: 10 });
  const all = (await Promise.all(sessions.map((s) => g.store.calls.listBySession(s.id)))).flat();
  return all.sort((a, b) => a.startedAt.localeCompare(b.startedAt)).at(-1);
}

describe("retries", () => {
  it("retries a rate limit after Retry-After and records both tries", async () => {
    gateway = await startGateway({
      script: [
        { kind: "error", status: 429, message: "Slow down", headers: { "retry-after": "0" } },
        { kind: "text", text: "Fine now" },
      ],
    });
    const res = await post(gateway);
    expect(res.status).toBe(200);
    expect(res.headers["x-gateway-attempts"]).toBe("2");
    expect(gateway.fake.requests).toHaveLength(2);
    const call = await lastCall(gateway);
    expect(call?.status).toBe("ok");
    expect(call?.attempts).toMatchObject([
      { provider: "openai", outcome: "retryable_error", httpStatus: 429, waitMs: 0 },
      { provider: "openai", outcome: "ok", httpStatus: 200 },
    ]);
  });

  it("gives up after the retries and passes the last error on", async () => {
    gateway = await startGateway({
      reply: () => ({ kind: "error", status: 503, message: "Overloaded" }),
    });
    const res = await post(gateway);
    expect(res.status).toBe(503);
    expect(res.body.error.message).toBe("Overloaded");
    expect(gateway.fake.requests).toHaveLength(3);
    const call = await lastCall(gateway);
    expect(call).toMatchObject({ status: "error", httpStatus: 503, errorMessage: "Overloaded" });
    expect(call?.attempts?.map((a) => a.outcome)).toEqual([
      "retryable_error",
      "retryable_error",
      "retryable_error",
    ]);
  });

  it("retries a connection the provider dropped", async () => {
    gateway = await startGateway({
      script: [{ kind: "disconnect" }, { kind: "text", text: "Back" }],
    });
    const res = await post(gateway);
    expect(res.status).toBe(200);
    const call = await lastCall(gateway);
    expect(call?.attempts?.[0]).toMatchObject({ outcome: "retryable_error", httpStatus: 502 });
  });

  it("times out a provider that sends nothing", async () => {
    gateway = await startGateway({
      script: [{ kind: "text", text: "Too late", delayMs: 500 }],
      reliability: { attemptTimeoutMs: 100, retryMax: 0 },
    });
    const res = await post(gateway);
    expect(res.status).toBe(504);
    const call = await lastCall(gateway);
    expect(call?.attempts).toMatchObject([{ outcome: "timeout", httpStatus: 504 }]);
  });
});

describe("fallback", () => {
  it("falls back along an alias chain and records where the answer came from", async () => {
    gateway = await startGateway({
      reply: (r) =>
        r.api === "chat.completions"
          ? { kind: "error", status: 500, message: "OpenAI is down" }
          : { kind: "text", text: "Claude here" },
      routes: { aliases: { smart: ["openai/gpt-test", "anthropic/claude-opus-5-5"] } },
      reliability: { retryMax: 1 },
    });
    const res = await post(gateway, { ...chat, model: "smart" });
    expect(res.status).toBe(200);
    expect(res.body.choices[0].message.content).toBe("Claude here");
    expect(res.headers["x-gateway-target"]).toBe("anthropic/claude-opus-5-5");
    expect(res.headers["x-gateway-attempts"]).toBe("3");
    const call = await lastCall(gateway);
    expect(call).toMatchObject({
      requestedModel: "smart",
      provider: "anthropic",
      target: "anthropic/claude-opus-5-5",
      routeRule: "alias:smart",
    });
    expect(call?.attempts?.map((a) => `${a.provider}:${a.outcome}`)).toEqual([
      "openai:retryable_error",
      "openai:retryable_error",
      "anthropic:ok",
    ]);
  });

  it("does not fall back on a bad request", async () => {
    gateway = await startGateway({
      reply: () => ({ kind: "error", status: 400, message: "Bad request" }),
      routes: { aliases: { smart: ["openai/gpt-test", "anthropic/claude-opus-5-5"] } },
    });
    const res = await post(gateway, { ...chat, model: "smart" });
    expect(res.status).toBe(400);
    expect(gateway.fake.requests).toHaveLength(1);
  });
});

describe("circuit breaker", () => {
  it("skips a provider after failures in a row, then lets one probe through", async () => {
    let now = 0;
    gateway = await startGateway({
      reply: () => ({ kind: "error", status: 500, message: "Down" }),
      reliability: { retryMax: 0, breakerFailures: 2, breakerCooldownMs: 1000 },
    });
    // Swap the gateway's clock for the breaker's checks.
    const breakers = createBreakers(
      { ...DEFAULT_RELIABILITY, breakerFailures: 2, breakerCooldownMs: 1000 },
      () => now,
    );
    breakers.failure("openai", "Down");
    breakers.failure("openai", "Down");
    expect(breakers.allow("openai")).toBe(false);
    now = 1500;
    expect(breakers.allow("openai")).toBe(true);
    expect(breakers.status()[0]?.state).toBe("half_open");
    breakers.failure("openai", "Still down");
    expect(breakers.allow("openai")).toBe(false);
    now = 3000;
    expect(breakers.allow("openai")).toBe(true);
    breakers.success("openai");
    expect(breakers.status()[0]).toMatchObject({ state: "closed", failures: 0 });

    // Through the gateway: two failures open it, the third call never reaches the provider.
    await post(gateway);
    await post(gateway);
    const res = await post(gateway);
    expect(res.status).toBe(503);
    expect(gateway.fake.requests).toHaveLength(2);
    const call = await lastCall(gateway);
    expect(call?.attempts).toMatchObject([{ outcome: "skipped_open" }]);
    expect(gateway.breakers.status()).toMatchObject([{ provider: "openai", state: "open" }]);
  });
});

describe("helpers", () => {
  it("reads Retry-After as seconds or as a date", () => {
    expect(retryAfterMs("2")).toBe(2000);
    expect(retryAfterMs(new Date(10_000).toUTCString(), 4000)).toBe(6000);
    expect(retryAfterMs("soon")).toBeUndefined();
    expect(retryAfterMs(null)).toBeUndefined();
  });

  it("backs off exponentially with jitter, under a cap", () => {
    const settings = { ...DEFAULT_RELIABILITY, retryBaseMs: 100, retryMaxWaitMs: 1000 };
    expect(backoffMs(0, settings, undefined, () => 0)).toBe(50);
    expect(backoffMs(0, settings, undefined, () => 1)).toBe(100);
    expect(backoffMs(3, settings, undefined, () => 1)).toBe(800);
    expect(backoffMs(9, settings, undefined, () => 1)).toBe(1000);
    expect(backoffMs(0, settings, 60_000)).toBe(1000);
  });

  it("routes by alias, prefix, model name and default", () => {
    const providers = [
      { name: "openai" as const, baseUrl: "x", apiKey: "k" },
      { name: "anthropic" as const, baseUrl: "x", apiKey: "k" },
      { name: "openrouter" as const, baseUrl: "x" },
    ];
    const routes = parseRoutes({
      aliases: { fast: ["openrouter/x/y", "openai/gpt-5.4-nano"] },
    });
    expect(resolveRoute("fast", "chat.completions", routes, providers)).toEqual({
      chain: [{ provider: "openai", model: "gpt-5.4-nano" }],
      rule: "alias:fast",
    });
    expect(resolveRoute("claude-opus-5-5", "chat.completions", routes, providers).rule).toBe(
      "model-name",
    );
    expect(resolveRoute("anthropic/claude-x", "messages", routes, providers).chain).toEqual([
      { provider: "anthropic", model: "claude-x" },
    ]);
    expect(resolveRoute("gpt-5", "responses", routes, providers)).toEqual({
      chain: [{ provider: "openai", model: "gpt-5" }],
      rule: "default",
    });
    expect(() => parseRoutes({ aliases: { bad: ["gpt-5"] } })).toThrow();
  });
});
