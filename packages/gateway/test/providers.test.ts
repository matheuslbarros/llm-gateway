import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { savePrice } from "../src/services/prices.ts";
import { startGateway, type TestGateway } from "./helpers.ts";

let gateway: TestGateway | undefined;

afterEach(async () => {
  await gateway?.close();
  gateway = undefined;
});

async function calls(g: TestGateway) {
  await g.recorder.idle();
  const sessions = await g.store.sessions.listByProject(g.project.id, { limit: 10 });
  const all = await Promise.all(sessions.map((s) => g.store.calls.listBySession(s.id)));
  return all.flat().sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

function sseData(text: string): Record<string, unknown>[] {
  return text
    .split("\n\n")
    .map((block) => block.split("\n").find((line) => line.startsWith("data: ")))
    .filter((line): line is string => line !== undefined && line !== "data: [DONE]")
    .map((line) => JSON.parse(line.slice("data: ".length)) as Record<string, unknown>);
}

describe("Anthropic Messages, native", () => {
  it("takes the project key as x-api-key and sends the gateway's own key upstream", async () => {
    gateway = await startGateway({
      script: [{ kind: "text", text: "Hi there", usage: { inputTokens: 1000, cachedTokens: 800 } }],
    });
    await savePrice(gateway.store, {
      model: "claude-haiku-5-5",
      inputPerMillion: 1,
      cachedInputPerMillion: 0.1,
      cacheWritePerMillion: 1.25,
      outputPerMillion: 5,
      effectiveFrom: "2000-01-01",
    });
    const res = await request(gateway.app)
      .post("/v1/messages")
      .set("x-api-key", gateway.key)
      .set("anthropic-version", "2023-06-01")
      .send({
        model: "claude-haiku-5-5",
        max_tokens: 100,
        system: "Be brief.",
        messages: [{ role: "user", content: "hello" }],
      });
    expect(res.status).toBe(200);
    expect(res.body.content[0].text).toBe("Hi there");
    expect(res.headers["x-gateway-target"]).toBe("anthropic/claude-haiku-5-5");
    const sent = gateway.fake.requests[0];
    expect(sent?.api).toBe("messages");
    expect(sent?.headers["x-api-key"]).toBe("sk-anthropic-secret");
    expect(sent?.headers.authorization).toBeUndefined();

    const [call] = await calls(gateway);
    expect(call).toMatchObject({
      api: "messages",
      provider: "anthropic",
      routeRule: "model-name",
      usage: { inputTokens: 1000, cachedInputTokens: 800, outputTokens: 24 },
    });
    // 200 uncached at $1, 800 cached at $0.10 and 24 output at $5, per million.
    expect(call?.costUsd).toBeCloseTo((200 * 1 + 800 * 0.1 + 24 * 5) / 1e6, 12);
    const body = await gateway.store.bodies.findByCallId(call?.id ?? "");
    expect(body?.input.map((m) => m.role)).toEqual(["system", "user"]);
  });

  it("records a streamed tool call and closes its step when the result comes back", async () => {
    gateway = await startGateway({
      script: [
        { kind: "tool_calls", calls: [{ name: "read_file", arguments: '{"path":"a.txt"}' }] },
        { kind: "text", text: "The file says hi." },
      ],
    });
    const g = gateway;
    const first = await request(g.app)
      .post("/v1/messages")
      .set("x-api-key", g.key)
      .set("x-gateway-session", "tools")
      .send({
        model: "claude-opus-5-5",
        max_tokens: 100,
        stream: true,
        messages: [{ role: "user", content: "read a.txt" }],
      });
    const events = sseData(first.text);
    const start = events.find((e) => e.type === "content_block_start") as {
      content_block: { id: string };
    };
    const toolId = start.content_block.id;
    await request(g.app)
      .post("/v1/messages")
      .set("x-api-key", g.key)
      .set("x-gateway-session", "tools")
      .send({
        model: "claude-opus-5-5",
        max_tokens: 100,
        messages: [
          { role: "user", content: "read a.txt" },
          {
            role: "assistant",
            content: [
              { type: "tool_use", id: toolId, name: "read_file", input: { path: "a.txt" } },
            ],
          },
          { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: "hi" }] },
        ],
      });
    const [one, two] = await calls(g);
    expect(one?.toolCalls).toEqual([
      { id: toolId, name: "read_file", arguments: '{"path":"a.txt"}' },
    ]);
    expect(one?.finishReason).toBe("tool_use");
    expect(two?.turn).toBe(1);
    const steps = await g.store.toolSteps.listBySession(one?.sessionId ?? "");
    expect(steps).toMatchObject([{ name: "read_file", result: "hi", resolvedByCallId: two?.id }]);
  });

  it("answers gateway errors on /v1/messages in Anthropic's shape", async () => {
    gateway = await startGateway();
    const res = await request(gateway.app).post("/v1/messages").send({ model: "claude-x" });
    expect(res.status).toBe(401);
    expect(res.body).toMatchObject({ type: "error", error: { type: "invalid_api_key" } });
  });
});

describe("Chat Completions translated to Anthropic", () => {
  it("translates the request and the answer, and keeps both shapes on the record", async () => {
    gateway = await startGateway({
      script: [
        {
          kind: "tool_calls",
          text: "Let me look.",
          calls: [{ name: "search", arguments: '{"q":"weather"}' }],
          usage: { inputTokens: 500, cachedTokens: 100, cacheWriteTokens: 300 },
        },
      ],
    });
    const completion = await gateway.client().chat.completions.create({
      model: "claude-sonnet-5-5",
      messages: [
        { role: "system", content: "You are terse." },
        { role: "user", content: "weather?" },
      ],
      tools: [
        {
          type: "function",
          function: { name: "search", parameters: { type: "object", properties: {} } },
        },
      ],
      temperature: 0.2,
    });
    const choice = completion.choices[0];
    expect(choice?.finish_reason).toBe("tool_calls");
    expect(choice?.message.content).toBe("Let me look.");
    const toolCall = choice?.message.tool_calls?.[0];
    expect(toolCall?.type === "function" ? toolCall.function : undefined).toEqual({
      name: "search",
      arguments: '{"q":"weather"}',
    });
    expect(completion.usage).toMatchObject({ prompt_tokens: 500, completion_tokens: 24 });

    const sent = gateway.fake.requests[0]?.body;
    expect(sent).toMatchObject({
      model: "claude-sonnet-5-5",
      max_tokens: 16000,
      system: [{ type: "text", text: "You are terse." }],
      messages: [{ role: "user", content: [{ type: "text", text: "weather?" }] }],
      tools: [{ name: "search", input_schema: { type: "object" } }],
      cache_control: { type: "ephemeral" },
    });
    expect(sent).not.toHaveProperty("temperature");

    const [call] = await calls(gateway);
    expect(call).toMatchObject({
      api: "chat.completions",
      provider: "anthropic",
      usage: { inputTokens: 500, cachedInputTokens: 100, cacheWriteTokens: 300 },
    });
    const body = await gateway.store.bodies.findByCallId(call?.id ?? "");
    expect(body?.upstream?.request).toMatchObject({ model: "claude-sonnet-5-5" });
    expect(body?.upstream?.response).toMatchObject({ type: "message", stop_reason: "tool_use" });
  });

  it("streams Anthropic events as Chat Completions chunks", async () => {
    gateway = await startGateway({
      script: [
        {
          kind: "tool_calls",
          text: "Checking.",
          calls: [{ name: "lookup", arguments: '{"id":7}' }],
          thinking: "The user wants item 7.",
        },
      ],
    });
    const stream = await gateway.client().chat.completions.create({
      model: "claude-opus-5-5",
      messages: [{ role: "user", content: "item 7" }],
      stream: true,
      stream_options: { include_usage: true },
    });
    let text = "";
    let args = "";
    let finish: string | null | undefined;
    let usage: unknown;
    for await (const chunk of stream) {
      const choice = chunk.choices[0];
      text += choice?.delta.content ?? "";
      args += choice?.delta.tool_calls?.[0]?.function?.arguments ?? "";
      finish = choice?.finish_reason ?? finish;
      usage = chunk.usage ?? usage;
    }
    expect(text).toBe("Checking.");
    expect(JSON.parse(args)).toEqual({ id: 7 });
    expect(finish).toBe("tool_calls");
    expect(usage).toMatchObject({ prompt_tokens: 120, completion_tokens: 24 });

    const [call] = await calls(gateway);
    expect(call).toMatchObject({
      stream: true,
      outputText: "Checking.",
      finishReason: "tool_calls",
    });
    expect(call?.ttftMs).toBeGreaterThanOrEqual(0);
  });

  it("puts Claude's thinking back in when the client sends a tool answer back", async () => {
    gateway = await startGateway({
      script: [
        {
          kind: "tool_calls",
          calls: [{ name: "lookup", arguments: "{}" }],
          thinking: "I should look it up.",
        },
        { kind: "text", text: "Found it." },
      ],
    });
    const client = gateway.client();
    const first = await client.chat.completions.create({
      model: "claude-opus-5-5",
      messages: [{ role: "user", content: "find it" }],
    });
    const message = first.choices[0]?.message;
    const toolCallId = message?.tool_calls?.[0]?.id ?? "";
    await client.chat.completions.create({
      model: "claude-opus-5-5",
      messages: [
        { role: "user", content: "find it" },
        { role: "assistant", content: null, tool_calls: message?.tool_calls ?? [] },
        { role: "tool", tool_call_id: toolCallId, content: "here" },
      ],
    });
    const second = gateway.fake.requests[1]?.body as { messages: { content: unknown[] }[] };
    expect(second.messages[1]?.content[0]).toMatchObject({
      type: "thinking",
      thinking: "I should look it up.",
    });
    expect(second.messages[2]?.content[0]).toMatchObject({
      type: "tool_result",
      tool_use_id: toolCallId,
      content: "here",
    });
  });

  it("turns Anthropic errors into OpenAI's error shape", async () => {
    gateway = await startGateway({
      script: [{ kind: "error", status: 400, message: "max_tokens is too large" }],
    });
    await expect(
      gateway.client().chat.completions.create({
        model: "claude-opus-5-5",
        messages: [{ role: "user", content: "hi" }],
      }),
    ).rejects.toMatchObject({ status: 400, message: expect.stringContaining("max_tokens") });
  });
});

describe("OpenRouter and routing", () => {
  it("sends openrouter/ models to OpenRouter without the prefix", async () => {
    gateway = await startGateway();
    await gateway.client().chat.completions.create({
      model: "openrouter/meta-llama/llama-4-scout",
      messages: [{ role: "user", content: "hi" }],
    });
    const sent = gateway.fake.requests[0];
    expect(sent?.body.model).toBe("meta-llama/llama-4-scout");
    expect(sent?.headers.authorization).toBe("Bearer sk-openrouter-secret");
    expect(sent?.headers["x-title"]).toBe("llm-gateway");
    const [call] = await calls(gateway);
    expect(call).toMatchObject({
      provider: "openrouter",
      requestedModel: "openrouter/meta-llama/llama-4-scout",
      target: "openrouter/meta-llama/llama-4-scout",
      routeRule: "prefix",
    });
  });

  it("refuses an API the provider can't answer", async () => {
    gateway = await startGateway();
    const res = await request(gateway.app)
      .post("/v1/responses")
      .set("authorization", `Bearer ${gateway.key}`)
      .send({ model: "openrouter/some/model", input: "hi" });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain("can answer responses");
  });

  it("says which key is missing", async () => {
    gateway = await startGateway({ providers: { anthropic: { noKey: true } } });
    const res = await request(gateway.app)
      .post("/v1/chat/completions")
      .set("authorization", `Bearer ${gateway.key}`)
      .send({ model: "claude-opus-5-5", messages: [{ role: "user", content: "hi" }] });
    expect(res.status).toBe(500);
    expect(res.body.error.message).toContain("ANTHROPIC_API_KEY");
  });
});
