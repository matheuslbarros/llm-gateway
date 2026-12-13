import type { ModelPrice } from "@llm-gateway/shared";
import mongoose from "mongoose";
import { describe, expect, it } from "vitest";
import { chatCompletions } from "../src/formats/chat-completions.ts";
import { responses } from "../src/formats/responses.ts";
import { createSseParser } from "../src/formats/sse.ts";
import { createModels } from "../src/repos/mongo/store.ts";
import { costOf, findPrice } from "../src/services/cost.ts";
import { looksLikeError } from "../src/services/recorder.ts";
import { identifySession } from "../src/services/session-key.ts";

describe("SSE parser", () => {
  it("joins events split across chunks and lines", () => {
    const parser = createSseParser();
    expect(parser.push("event: a\nda")).toEqual([]);
    expect(parser.push('ta: {"x":1}\r\n\r\ndata: [DONE]')).toEqual([
      { event: "a", data: '{"x":1}' },
    ]);
    expect(parser.push("\n\n")).toEqual([{ data: "[DONE]" }]);
    expect(parser.push(": comment\n\ndata: a\ndata: b\n\n")).toEqual([{ data: "a\nb" }]);
  });
});

describe("formats", () => {
  it("reads Responses input items into messages", () => {
    const parsed = responses.parseRequest({
      model: "m",
      instructions: "sys",
      input: [
        { role: "user", content: [{ type: "input_text", text: "hi" }, { type: "input_image" }] },
        { type: "reasoning", encrypted_content: "..." },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "calling" }] },
        { type: "function_call", call_id: "c1", name: "ls", arguments: "{}" },
        { type: "function_call_output", call_id: "c1", output: "a.txt" },
      ],
    });
    expect(parsed.messages).toEqual([
      { role: "system", text: "sys" },
      { role: "user", text: "hi\n[image]" },
      {
        role: "assistant",
        text: "calling",
        toolCalls: [{ id: "c1", name: "ls", arguments: "{}" }],
      },
      { role: "tool", text: "a.txt", toolCallId: "c1" },
    ]);
  });

  it("maps a cut-off Responses answer to finish reason length", () => {
    const parsed = responses.parseResponse({
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
      output: [],
    });
    expect(parsed.finishReason).toBe("length");
  });

  it("keeps a Responses stream that ended early", () => {
    const assembler = responses.createAssembler();
    assembler.push({
      data: JSON.stringify({ type: "response.created", response: { id: "r", model: "m" } }),
    });
    assembler.push({
      data: JSON.stringify({
        type: "response.output_item.done",
        output_index: 0,
        item: {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "par" }],
        },
      }),
    });
    const parsed = responses.parseResponse(assembler.result());
    expect(parsed.outputText).toBe("par");
    expect(parsed.finishReason).toBe("stream_ended_early");
  });

  it("assembles streamed Chat Completions tool calls", () => {
    const assembler = chatCompletions.createAssembler();
    const chunk = (delta: unknown, finish: string | null = null) => ({
      data: JSON.stringify({
        id: "x",
        model: "m",
        choices: [{ index: 0, delta, finish_reason: finish }],
      }),
    });
    assembler.push(
      chunk({ tool_calls: [{ index: 0, id: "t1", function: { name: "ls", arguments: '{"a"' } }] }),
    );
    assembler.push(
      chunk({ tool_calls: [{ index: 0, function: { arguments: ":1}" } }] }, "tool_calls"),
    );
    expect(assembler.sawOutput).toBe(true);
    const parsed = chatCompletions.parseResponse(assembler.result());
    expect(parsed.toolCalls).toEqual([{ id: "t1", name: "ls", arguments: '{"a":1}' }]);
    expect(parsed.finishReason).toBe("tool_calls");
  });

  it("only adds include_usage to a stream that lacks it", () => {
    expect(chatCompletions.prepareUpstreamBody({ stream: false })).toBeUndefined();
    expect(
      chatCompletions.prepareUpstreamBody({
        stream: true,
        stream_options: { include_usage: true },
      }),
    ).toBeUndefined();
    expect(chatCompletions.prepareUpstreamBody({ stream: true })).toEqual({
      stream: true,
      stream_options: { include_usage: true },
    });
  });
});

describe("cost", () => {
  const price = (model: string, effectiveFrom: string, input = 1): ModelPrice => ({
    model,
    effectiveFrom,
    inputPerMillion: input,
    cachedInputPerMillion: input / 10,
    cacheWritePerMillion: input,
    outputPerMillion: input * 4,
  });

  it("prefers an exact name, then the longest prefix, then the newest started price", () => {
    const prices = [
      price("gpt-5", "2026-01-01", 1),
      price("gpt-5.4", "2026-01-01", 2),
      price("gpt-5.4-nano", "2026-01-01", 3),
      price("gpt-5.4-nano", "2026-06-01", 4),
    ];
    expect(findPrice(prices, ["gpt-5.4-nano-2026-03-05"], "2026-05-01")?.inputPerMillion).toBe(3);
    expect(findPrice(prices, ["gpt-5.4-nano-2026-03-05"], "2026-07-01")?.inputPerMillion).toBe(4);
    expect(findPrice(prices, ["gpt-5.4-mini"], "2026-07-01")?.inputPerMillion).toBe(2);
    expect(findPrice(prices, ["o9"], "2026-07-01")).toBeUndefined();
    expect(findPrice(prices, ["gpt-5"], "2025-01-01")).toBeUndefined();
  });

  it("prices cached tokens apart from the rest of the input", () => {
    const usage = {
      inputTokens: 1000,
      cachedInputTokens: 800,
      cacheWriteTokens: 0,
      outputTokens: 100,
      reasoningTokens: 0,
    };
    expect(costOf(usage, price("m", "2000-01-01", 10))).toBeCloseTo(
      (200 * 10 + 800 * 1 + 100 * 40) / 1e6,
    );
  });
});

describe("helpers", () => {
  it("keeps sessions of different projects apart", () => {
    const request = {
      model: "m",
      stream: false,
      messages: [{ role: "user" as const, text: "hi" }],
    };
    const a = identifySession("p1", undefined, request);
    expect(identifySession("p1", undefined, request).id).toBe(a.id);
    expect(identifySession("p2", undefined, request).id).not.toBe(a.id);
    expect(identifySession("p1", " s ", request)).toMatchObject({ source: "header", key: "s" });
  });

  it("guesses error-looking tool results", () => {
    expect(looksLikeError("Error: ENOENT")).toBe(true);
    expect(looksLikeError("Traceback (most recent call last)")).toBe(true);
    expect(looksLikeError("All 12 tests passed")).toBe(false);
  });
});

describe("MongoDB schemas", () => {
  const models = createModels(mongoose.createConnection());

  it("accept a full call and reject a broken one", async () => {
    const call = new models.Call({
      _id: "call_1",
      projectId: "p",
      sessionId: "s",
      api: "responses",
      provider: "openai",
      requestedModel: "m",
      model: "m",
      stream: true,
      status: "ok",
      httpStatus: 200,
      startedAt: "2026-01-01T00:00:00.000Z",
      endedAt: "2026-01-01T00:00:01.000Z",
      latencyMs: 1000,
      turn: 1,
      sequence: 1,
      usage: {
        inputTokens: 1,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 1,
        reasoningTokens: 0,
      },
      messageCount: 1,
      toolCalls: [{ id: "c", name: "ls", arguments: "{}" }],
    });
    await expect(call.validate()).resolves.toBeUndefined();
    const broken = new models.Call({ _id: "call_2", status: "maybe" });
    const error = await broken.validate().catch((e: { errors: object }) => e);
    expect(Object.keys(error?.errors ?? {})).toEqual(
      expect.arrayContaining(["status", "projectId"]),
    );
  });

  it("refuse negative prices", async () => {
    const priceDoc = new models.Price({
      _id: "m@2000-01-01",
      model: "m",
      inputPerMillion: -1,
      cachedInputPerMillion: 0,
      cacheWritePerMillion: 0,
      outputPerMillion: 1,
      effectiveFrom: "2000-01-01",
    });
    const error = await priceDoc.validate().catch((e: { errors: Record<string, unknown> }) => e);
    expect(error?.errors.inputPerMillion).toBeDefined();
  });
});
