import type {
  CallAttempt,
  CallSummary,
  ProjectOverview,
  ProvidersReport,
} from "@llm-gateway/shared";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import type { ProviderConfig } from "../src/providers/index.ts";
import {
  buildOverview,
  buildProviderHealth,
  dayIn,
  percentile,
  rangeDays,
} from "../src/services/stats.ts";
import { startGateway, type TestGateway } from "./helpers.ts";

let gateway: TestGateway | undefined;

afterEach(async () => {
  await gateway?.close();
  gateway = undefined;
});

let nextId = 0;

function call(overrides: Partial<CallSummary>): CallSummary {
  nextId += 1;
  return {
    id: `call_${nextId}`,
    projectId: "p1",
    sessionId: "s1",
    api: "chat.completions",
    provider: "openai",
    requestedModel: "gpt-test",
    model: "gpt-test",
    stream: false,
    status: "ok",
    httpStatus: 200,
    startedAt: "2026-12-10T15:00:00.000Z",
    endedAt: "2026-12-10T15:00:01.000Z",
    latencyMs: 1000,
    turn: 1,
    sequence: nextId,
    messageCount: 1,
    toolCalls: [],
    ...overrides,
  };
}

function attempt(overrides: Partial<CallAttempt>): CallAttempt {
  return {
    provider: "openai",
    model: "gpt-test",
    startedAt: "2026-12-10T15:00:00.000Z",
    latencyMs: 100,
    outcome: "ok",
    httpStatus: 200,
    ...overrides,
  };
}

const usage = (input: number, cached: number, output: number) => ({
  inputTokens: input,
  cachedInputTokens: cached,
  cacheWriteTokens: 0,
  outputTokens: output,
  reasoningTokens: 0,
});

describe("percentile", () => {
  it("uses the nearest rank", () => {
    const values = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(values, 50)).toBe(50);
    expect(percentile(values, 95)).toBe(95);
    expect(percentile([7], 95)).toBe(7);
    expect(percentile([], 50)).toBeUndefined();
  });
});

describe("days", () => {
  it("puts an instant on the day of the time zone", () => {
    // 01:30 UTC on Dec 11 is still Dec 10 in São Paulo.
    expect(dayIn("2026-12-11T01:30:00Z", "America/Sao_Paulo")).toBe("2026-12-10");
    expect(dayIn("2026-12-11T01:30:00Z", "UTC")).toBe("2026-12-11");
  });

  it("lists every day of the range, ending today", () => {
    const now = new Date("2026-12-14T12:00:00Z");
    expect(rangeDays(3, "UTC", now)).toEqual(["2026-12-12", "2026-12-13", "2026-12-14"]);
    expect(rangeDays(1, "UTC", now)).toEqual(["2026-12-14"]);
  });
});

describe("overview", () => {
  const now = new Date("2026-12-14T18:00:00Z");

  it("adds up cost, errors, tokens and latency by day, model and provider", () => {
    const calls = [
      call({ startedAt: "2026-12-13T10:00:00Z", costUsd: 0.1, usage: usage(1000, 800, 50) }),
      call({ startedAt: "2026-12-13T11:00:00Z", costUsd: 0.2, latencyMs: 3000 }),
      call({
        startedAt: "2026-12-14T10:00:00Z",
        provider: "anthropic",
        model: "claude-test",
        costUsd: 0.5,
        attempts: [
          attempt({ outcome: "retryable_error", httpStatus: 503 }),
          attempt({ provider: "anthropic", model: "claude-test" }),
        ],
      }),
      call({ startedAt: "2026-12-14T11:00:00Z", status: "error", httpStatus: 500 }),
      call({ startedAt: "2026-12-14T12:00:00Z", usage: usage(10, 0, 5) }),
      // Outside the range.
      call({ startedAt: "2026-12-01T10:00:00Z", costUsd: 9 }),
    ];
    const overview = buildOverview(calls, { days: 3, timeZone: "UTC", now });

    expect(overview.byDay.map((d) => d.day)).toEqual(["2026-12-12", "2026-12-13", "2026-12-14"]);
    expect(overview.byDay[0]).toMatchObject({ calls: 0, costUsd: 0 });
    expect(overview.byDay[1]).toMatchObject({ calls: 2, costUsd: 0.3, p50LatencyMs: 1000 });
    expect(overview.byDay[2]).toMatchObject({ calls: 3, errors: 1, retried: 1, fellBack: 1 });

    expect(overview.totals).toMatchObject({
      calls: 5,
      errors: 1,
      costUsd: 0.8,
      unpriced: 1,
      inputTokens: 1010,
      cachedInputTokens: 800,
      outputTokens: 55,
      p95LatencyMs: 3000,
    });
    expect(overview.byModel.map((m) => m.key)).toEqual(["claude-test", "gpt-test"]);
    expect(overview.byProvider).toMatchObject([
      { key: "anthropic", calls: 1, costUsd: 0.5 },
      { key: "openai", calls: 4, errors: 1 },
    ]);
  });

  it("groups by the day of the asked time zone", () => {
    const calls = [call({ startedAt: "2026-12-14T01:00:00Z" })];
    const saoPaulo = buildOverview(calls, { days: 2, timeZone: "America/Sao_Paulo", now });
    expect(saoPaulo.byDay.find((d) => d.day === "2026-12-13")?.calls).toBe(1);
  });
});

describe("provider health", () => {
  const providers: ProviderConfig[] = [
    { name: "openai", baseUrl: "http://x", apiKey: "k" },
    { name: "anthropic", baseUrl: "http://x", apiKey: "k" },
    { name: "openrouter", baseUrl: "http://x" },
  ];

  it("counts tries, failures and skips per provider and model", () => {
    const calls = [
      call({
        attempts: [
          attempt({ outcome: "retryable_error", httpStatus: 503, errorMessage: "Overloaded" }),
          attempt({ outcome: "timeout", startedAt: "2026-12-10T15:00:05Z" }),
          attempt({ provider: "anthropic", model: "claude-test", latencyMs: 400 }),
        ],
      }),
      call({
        attempts: [attempt({ outcome: "skipped_open" }), attempt({ provider: "anthropic" })],
      }),
      call({ status: "error", httpStatus: 400, errorMessage: "Bad input" }),
    ];
    const health = buildProviderHealth(calls, providers, [
      { provider: "openai", state: "open", failures: 5, openedAt: "2026-12-10T15:00:06Z" },
    ]);

    const openai = health.find((p) => p.name === "openai");
    expect(openai).toMatchObject({
      configured: true,
      tries: 3,
      ok: 0,
      failed: 1,
      timeouts: 1,
      rejected: 1,
      skipped: 1,
      breaker: { state: "open", failures: 5 },
      lastFailure: { at: "2026-12-10T15:00:05Z" },
    });
    const anthropic = health.find((p) => p.name === "anthropic");
    expect(anthropic).toMatchObject({ tries: 2, ok: 2, breaker: { state: "closed" } });
    expect(anthropic?.models.map((m) => m.model)).toEqual(["claude-test", "gpt-test"]);
    expect(health.find((p) => p.name === "openrouter")).toMatchObject({
      configured: false,
      tries: 0,
    });
  });
});

describe("stats API", () => {
  it("serves a project's overview in the asked time zone", async () => {
    gateway = await startGateway({ reply: () => ({ kind: "text", text: "Hi" }) });
    await request(gateway.app)
      .post("/v1/chat/completions")
      .set("authorization", `Bearer ${gateway.key}`)
      .send({ model: "gpt-test", messages: [{ role: "user", content: "hi" }] });
    await gateway.recorder.idle();

    const res = await request(gateway.app).get(
      `/api/projects/${gateway.project.id}/overview?days=7&tz=America/Sao_Paulo`,
    );
    expect(res.status).toBe(200);
    const overview = res.body as ProjectOverview;
    expect(overview.byDay).toHaveLength(7);
    expect(overview.timeZone).toBe("America/Sao_Paulo");
    expect(overview.totals.calls).toBe(1);
  });

  it("refuses a time zone it doesn't know", async () => {
    gateway = await startGateway();
    const res = await request(gateway.app).get(
      `/api/projects/${gateway.project.id}/overview?tz=Mars/Base`,
    );
    expect(res.status).toBe(400);
  });

  it("shows each provider's breaker as it stands", async () => {
    gateway = await startGateway({
      reliability: { retryMax: 0, breakerFailures: 1 },
      reply: () => ({ kind: "error", status: 503, message: "Overloaded" }),
    });
    await request(gateway.app)
      .post("/v1/chat/completions")
      .set("authorization", `Bearer ${gateway.key}`)
      .send({ model: "gpt-test", messages: [{ role: "user", content: "hi" }] });
    await gateway.recorder.idle();

    const res = await request(gateway.app).get("/api/providers?days=1");
    expect(res.status).toBe(200);
    const openai = (res.body as ProvidersReport).providers.find((p) => p.name === "openai");
    expect(openai).toMatchObject({ tries: 1, failed: 1, breaker: { state: "open" } });
  });
});
