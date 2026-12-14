import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { startGateway, type TestGateway } from "./helpers.ts";

let gateway: TestGateway | undefined;
afterEach(async () => {
  await gateway?.close();
  gateway = undefined;
});

async function onlyCall(g: TestGateway) {
  await g.recorder.idle();
  const sessions = await g.store.sessions.listByProject(g.project.id, { limit: 10 });
  expect(sessions).toHaveLength(1);
  const calls = await g.store.calls.listBySession(sessions[0]?.id ?? "");
  expect(calls).toHaveLength(1);
  return { session: sessions[0], call: calls[0] };
}

describe("proxy", () => {
  it("answers /health", async () => {
    gateway = await startGateway();
    const res = await request(gateway.app).get("/health");
    expect(res.body).toEqual({
      status: "ok",
      store: "memory",
      providers: [
        { name: "openai", configured: true },
        { name: "anthropic", configured: true },
        { name: "openrouter", configured: true },
      ],
    });
  });

  it("refuses calls without a project key, in OpenAI's error shape", async () => {
    gateway = await startGateway();
    const res = await request(gateway.app).post("/v1/responses").send({ model: "m", input: "hi" });
    expect(res.status).toBe(401);
    expect(res.body.error.type).toBe("invalid_api_key");
    const wrong = await request(gateway.app)
      .post("/v1/responses")
      .set("authorization", "Bearer gw_not_a_real_key_at_all")
      .send({ model: "m", input: "hi" });
    expect(wrong.status).toBe(401);
    expect(gateway.fake.requests).toHaveLength(0);
  });

  it("swaps the project key for the gateway's own provider key", async () => {
    gateway = await startGateway();
    await gateway.client().responses.create({ model: "gpt-test", input: "hi" });
    expect(gateway.fake.requests[0]?.headers.authorization).toBe("Bearer sk-openai-secret");
  });

  it("passes a Chat Completions call through and records it", async () => {
    gateway = await startGateway({
      script: [{ kind: "text", text: "Hi Matheus", usage: { inputTokens: 50, outputTokens: 5 } }],
    });
    const answer = await gateway.client().chat.completions.create({
      model: "gpt-test",
      messages: [
        { role: "system", content: "Be brief." },
        { role: "user", content: "Say hi" },
      ],
    });
    expect(answer.choices[0]?.message.content).toBe("Hi Matheus");
    const { session, call } = await onlyCall(gateway);
    expect(call).toMatchObject({
      api: "chat.completions",
      status: "ok",
      httpStatus: 200,
      stream: false,
      turn: 1,
      sequence: 1,
      outputText: "Hi Matheus",
      lastUserText: "Say hi",
      finishReason: "stop",
      usage: { inputTokens: 50, outputTokens: 5 },
    });
    expect(session).toMatchObject({ source: "inferred", title: "Say hi", callCount: 1 });
    const body = await gateway.store.bodies.findByCallId(call?.id ?? "");
    expect(body?.input.map((m) => m.role)).toEqual(["system", "user"]);
    expect(JSON.stringify(body)).not.toContain("sk-openai-secret");
    expect(JSON.stringify(body)).not.toContain(gateway.key);
  });

  it("streams Chat Completions, asking the provider for usage when the client didn't", async () => {
    gateway = await startGateway({
      eventDelayMs: 2,
      script: [
        { kind: "text", text: "one two three", usage: { inputTokens: 80, cachedTokens: 64 } },
      ],
    });
    const stream = await gateway.client().chat.completions.create({
      model: "gpt-test",
      messages: [{ role: "user", content: "count" }],
      stream: true,
    });
    let text = "";
    for await (const chunk of stream) text += chunk.choices[0]?.delta?.content ?? "";
    expect(text).toBe("one two three");
    expect(gateway.fake.requests[0]?.body.stream_options).toEqual({ include_usage: true });
    const { call } = await onlyCall(gateway);
    expect(call).toMatchObject({
      stream: true,
      outputText: "one two three",
      usage: { inputTokens: 80, cachedInputTokens: 64 },
    });
    expect(call?.ttftMs).toBeGreaterThan(0);
  });

  it("streams the Responses API through the SDK's stream helper and records the final response", async () => {
    gateway = await startGateway({
      eventDelayMs: 1,
      script: [{ kind: "text", text: "Streamed answer", usage: { reasoningTokens: 10 } }],
    });
    const stream = gateway.client().responses.stream({
      model: "gpt-test",
      instructions: "You are terse.",
      input: [{ role: "user", content: "Tell me" }],
      prompt_cache_key: "agent-harness-abc",
    });
    const final = await stream.finalResponse();
    expect(final.output_text).toBe("Streamed answer");
    const { session, call } = await onlyCall(gateway);
    expect(session).toMatchObject({ source: "cache_key", title: "Tell me" });
    expect(call).toMatchObject({
      api: "responses",
      stream: true,
      outputText: "Streamed answer",
      finishReason: "stop",
      usage: { reasoningTokens: 10 },
    });
    const body = await gateway.store.bodies.findByCallId(call?.id ?? "");
    expect(body?.response).toMatchObject({ status: "completed" });
  });

  it("passes errors retrying won't fix through unchanged and records them", async () => {
    gateway = await startGateway({
      script: [{ kind: "error", status: 400, message: "Bad input" }],
    });
    await expect(
      gateway.client().responses.create({ model: "gpt-test", input: "hi" }),
    ).rejects.toMatchObject({ status: 400 });
    expect(gateway.fake.requests).toHaveLength(1);
    const { session, call } = await onlyCall(gateway);
    expect(call).toMatchObject({ status: "error", httpStatus: 400, errorMessage: "Bad input" });
    expect(session?.errorCount).toBe(1);
  });

  it("answers 502 when the provider can't be reached", async () => {
    gateway = await startGateway({ unreachable: true });
    const res = await request(gateway.app)
      .post("/v1/chat/completions")
      .set("authorization", `Bearer ${gateway.key}`)
      .send({ model: "gpt-test", messages: [{ role: "user", content: "hi" }] });
    expect(res.status).toBe(502);
    expect(res.body.error.type).toBe("upstream_error");
    expect(res.body.error.message).toContain("Could not reach openai");
    const { call } = await onlyCall(gateway);
    expect(call).toMatchObject({ status: "error", httpStatus: 502 });
  });

  it("rejects a body that isn't JSON", async () => {
    gateway = await startGateway();
    const res = await request(gateway.app)
      .post("/v1/responses")
      .set("authorization", `Bearer ${gateway.key}`)
      .set("content-type", "application/json")
      .send("{not json");
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain("not valid JSON");
  });

  it("records a call as aborted when the client hangs up mid-stream", async () => {
    gateway = await startGateway({
      eventDelayMs: 20,
      script: [{ kind: "text", text: "a b c d e f g h" }],
    });
    const controller = new AbortController();
    const stream = await gateway
      .client()
      .chat.completions.create(
        { model: "gpt-test", messages: [{ role: "user", content: "long" }], stream: true },
        { signal: controller.signal },
      );
    try {
      for await (const _chunk of stream) controller.abort();
    } catch {
      // The SDK may end the loop quietly or throw; either way the client has hung up.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    const { call } = await onlyCall(gateway);
    expect(call?.status).toBe("aborted");
  });

  it("says which routes it serves when asked for another", async () => {
    gateway = await startGateway();
    const res = await request(gateway.app).get("/v1/models");
    expect(res.status).toBe(404);
    expect(res.body.error.message).toContain("/v1/messages");
  });
});
