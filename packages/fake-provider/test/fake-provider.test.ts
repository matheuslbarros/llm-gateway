import OpenAI from "openai";
import { afterEach, describe, expect, it } from "vitest";
import { type FakeProvider, startFakeProvider } from "../src/index.ts";

let fake: FakeProvider | undefined;
afterEach(async () => {
  await fake?.close();
  fake = undefined;
});

function client(url: string): OpenAI {
  return new OpenAI({ baseURL: url, apiKey: "test", maxRetries: 0 });
}

describe("fake provider", () => {
  it("answers Chat Completions with and without a stream", async () => {
    fake = await startFakeProvider({
      script: [
        { kind: "text", text: "First answer" },
        { kind: "tool_calls", calls: [{ name: "read_file", arguments: '{"path":"a.md"}' }] },
      ],
    });
    const openai = client(fake.url);
    const plain = await openai.chat.completions.create({
      model: "gpt-test",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(plain.choices[0]?.message.content).toBe("First answer");

    const stream = await openai.chat.completions.create({
      model: "gpt-test",
      messages: [{ role: "user", content: "hi" }],
      stream: true,
      stream_options: { include_usage: true },
    });
    let args = "";
    let usage: unknown;
    for await (const chunk of stream) {
      args += chunk.choices[0]?.delta.tool_calls?.[0]?.function?.arguments ?? "";
      if (chunk.usage) usage = chunk.usage;
    }
    expect(args).toBe('{"path":"a.md"}');
    expect(usage).toMatchObject({ prompt_tokens: 120 });
  });

  it("answers the Responses API in a way the SDK's stream helper accepts", async () => {
    fake = await startFakeProvider({
      script: [
        { kind: "text", text: "Streamed hello there" },
        { kind: "tool_calls", calls: [{ name: "ls", arguments: "{}" }], text: "Let me look." },
      ],
    });
    const openai = client(fake.url);
    const stream = openai.responses.stream({ model: "gpt-test", input: "hi" });
    const final = await stream.finalResponse();
    expect(final.output_text).toBe("Streamed hello there");

    const second = await openai.responses.create({ model: "gpt-test", input: "again" });
    expect(second.output.map((item) => item.type)).toEqual(["message", "function_call"]);
    expect(fake.requests).toHaveLength(2);
  });

  it("returns scripted errors in OpenAI's shape", async () => {
    fake = await startFakeProvider({
      script: [{ kind: "error", status: 429, message: "Slow down" }],
    });
    await expect(
      client(fake.url).responses.create({ model: "gpt-test", input: "hi" }),
    ).rejects.toMatchObject({ status: 429 });
  });
});
