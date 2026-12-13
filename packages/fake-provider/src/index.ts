/**
 * A scripted HTTP server that answers like the OpenAI Chat Completions and Responses APIs,
 * streamed or not. Tests and the demo data script point the gateway at it so nothing calls a
 * real provider.
 */
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeUsage {
  readonly inputTokens: number;
  readonly cachedTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
}

export interface FakeToolCall {
  readonly name: string;
  readonly arguments: string;
}

export type FakeReply =
  | {
      readonly kind: "text";
      readonly text: string;
      readonly usage?: Partial<FakeUsage>;
      /** Ends the answer as if it hit the output token limit. */
      readonly cutOff?: boolean;
    }
  | {
      readonly kind: "tool_calls";
      readonly calls: readonly FakeToolCall[];
      readonly text?: string;
      readonly usage?: Partial<FakeUsage>;
    }
  | { readonly kind: "error"; readonly status: number; readonly message: string };

export type FakeApi = "chat.completions" | "responses";

export interface FakeRequest {
  readonly api: FakeApi;
  readonly body: Record<string, unknown>;
  readonly headers: IncomingMessage["headers"];
}

export interface FakeProviderOptions {
  /** Replies in order; when they run out, every request gets a short text reply. */
  readonly script?: readonly FakeReply[];
  /** Or decide each reply from the request. Wins over `script`. */
  readonly reply?: (request: FakeRequest) => FakeReply;
  /** Pause between streamed events, so time-to-first-token and latency are not zero. */
  readonly eventDelayMs?: number;
}

export interface FakeProvider {
  /** Base URL including `/v1`, ready for `OPENAI_BASE_URL`. */
  readonly url: string;
  readonly requests: FakeRequest[];
  close(): Promise<void>;
}

const DEFAULT_USAGE: FakeUsage = {
  inputTokens: 120,
  cachedTokens: 0,
  outputTokens: 24,
  reasoningTokens: 0,
};

export async function startFakeProvider(options: FakeProviderOptions = {}): Promise<FakeProvider> {
  const requests: FakeRequest[] = [];
  const script = [...(options.script ?? [])];
  const delay = options.eventDelayMs ?? 0;

  function nextReply(request: FakeRequest): FakeReply {
    if (options.reply) return options.reply(request);
    return script.shift() ?? { kind: "text", text: "Hello from the fake provider." };
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: { message: String(error) } }));
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = (req.url ?? "").split("?")[0];
    const api: FakeApi | undefined =
      path === "/v1/chat/completions"
        ? "chat.completions"
        : path === "/v1/responses"
          ? "responses"
          : undefined;
    if (req.method !== "POST" || !api) {
      sendJson(res, 404, { error: { message: `No route for ${req.method} ${path}` } });
      return;
    }
    const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
    const request: FakeRequest = { api, body, headers: req.headers };
    requests.push(request);
    const reply = nextReply(request);
    if (reply.kind === "error") {
      sendJson(res, reply.status, {
        error: { message: reply.message, type: "fake_error", param: null, code: null },
      });
      return;
    }
    const model = typeof body.model === "string" ? body.model : "fake-model";
    if (api === "chat.completions") {
      const includeUsage = Boolean(
        (body.stream_options as { include_usage?: boolean } | undefined)?.include_usage,
      );
      if (body.stream === true) await streamChat(res, model, reply, includeUsage, delay);
      else sendJson(res, 200, chatCompletion(model, reply));
      return;
    }
    if (body.stream === true) await streamResponse(res, model, reply, delay);
    else sendJson(res, 200, responseObject(model, reply, "completed"));
  }

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => closeServer(server),
  };
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.closeAllConnections();
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

function usageOf(reply: Exclude<FakeReply, { kind: "error" }>): FakeUsage {
  return { ...DEFAULT_USAGE, ...reply.usage };
}

/** Splits text into a few pieces so a stream has more than one delta. */
function pieces(text: string): string[] {
  const words = text.split(/(?<= )/);
  return words.length > 0 ? words : [text];
}

function finishReason(reply: Exclude<FakeReply, { kind: "error" }>): string {
  if (reply.kind === "tool_calls") return "tool_calls";
  return reply.cutOff ? "length" : "stop";
}

function toolCallIds(calls: readonly FakeToolCall[]): string[] {
  return calls.map(() => `call_${randomUUID().slice(0, 12)}`);
}

// ---------------------------------------------------------------- Chat Completions

function chatUsage(usage: FakeUsage) {
  return {
    prompt_tokens: usage.inputTokens,
    completion_tokens: usage.outputTokens,
    total_tokens: usage.inputTokens + usage.outputTokens,
    prompt_tokens_details: { cached_tokens: usage.cachedTokens },
    completion_tokens_details: { reasoning_tokens: usage.reasoningTokens },
  };
}

function chatCompletion(model: string, reply: Exclude<FakeReply, { kind: "error" }>) {
  const calls = reply.kind === "tool_calls" ? reply.calls : [];
  const ids = toolCallIds(calls);
  const text = reply.kind === "text" ? reply.text : (reply.text ?? null);
  return {
    id: `chatcmpl-${randomUUID()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: text,
          refusal: null,
          ...(calls.length > 0
            ? {
                tool_calls: calls.map((call, i) => ({
                  id: ids[i],
                  type: "function",
                  function: { name: call.name, arguments: call.arguments },
                })),
              }
            : {}),
        },
        finish_reason: finishReason(reply),
        logprobs: null,
      },
    ],
    usage: chatUsage(usageOf(reply)),
  };
}

async function streamChat(
  res: ServerResponse,
  model: string,
  reply: Exclude<FakeReply, { kind: "error" }>,
  includeUsage: boolean,
  delay: number,
): Promise<void> {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const id = `chatcmpl-${randomUUID()}`;
  const created = Math.floor(Date.now() / 1000);
  async function chunk(choices: unknown[], extra: Record<string, unknown> = {}): Promise<void> {
    await sleep(delay);
    const data = { id, object: "chat.completion.chunk", created, model, choices, ...extra };
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  }
  await chunk([{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }]);
  const text = reply.kind === "text" ? reply.text : reply.text;
  if (text) {
    for (const piece of pieces(text)) {
      await chunk([{ index: 0, delta: { content: piece }, finish_reason: null }]);
    }
  }
  const calls = reply.kind === "tool_calls" ? reply.calls : [];
  const ids = toolCallIds(calls);
  for (const [i, call] of calls.entries()) {
    await chunk([
      {
        index: 0,
        delta: {
          tool_calls: [
            {
              index: i,
              id: ids[i],
              type: "function",
              function: { name: call.name, arguments: "" },
            },
          ],
        },
        finish_reason: null,
      },
    ]);
    const half = Math.ceil(call.arguments.length / 2);
    for (const part of [call.arguments.slice(0, half), call.arguments.slice(half)]) {
      if (!part) continue;
      await chunk([
        {
          index: 0,
          delta: { tool_calls: [{ index: i, function: { arguments: part } }] },
          finish_reason: null,
        },
      ]);
    }
  }
  await chunk([{ index: 0, delta: {}, finish_reason: finishReason(reply) }]);
  if (includeUsage) await chunk([], { usage: chatUsage(usageOf(reply)) });
  res.write("data: [DONE]\n\n");
  res.end();
}

// ---------------------------------------------------------------- Responses

interface ResponseItem {
  readonly type: string;
  readonly id: string;
  readonly [key: string]: unknown;
}

function responseItems(reply: Exclude<FakeReply, { kind: "error" }>): ResponseItem[] {
  const items: ResponseItem[] = [];
  const text = reply.kind === "text" ? reply.text : reply.text;
  if (text) {
    items.push({
      type: "message",
      id: `msg_${randomUUID().replaceAll("-", "")}`,
      status: "completed",
      role: "assistant",
      content: [{ type: "output_text", text, annotations: [], logprobs: [] }],
    });
  }
  if (reply.kind === "tool_calls") {
    const ids = toolCallIds(reply.calls);
    for (const [i, call] of reply.calls.entries()) {
      items.push({
        type: "function_call",
        id: `fc_${randomUUID().replaceAll("-", "")}`,
        call_id: ids[i],
        name: call.name,
        arguments: call.arguments,
        status: "completed",
      });
    }
  }
  return items;
}

function responseObject(
  model: string,
  reply: Exclude<FakeReply, { kind: "error" }>,
  status: "in_progress" | "completed",
  items: ResponseItem[] = responseItems(reply),
  id = `resp_${randomUUID().replaceAll("-", "")}`,
) {
  const usage = usageOf(reply);
  const cutOff = status === "completed" && reply.kind === "text" && reply.cutOff === true;
  return {
    id,
    object: "response",
    created_at: Math.floor(Date.now() / 1000),
    status: cutOff ? "incomplete" : status,
    error: null,
    incomplete_details: cutOff ? { reason: "max_output_tokens" } : null,
    instructions: null,
    max_output_tokens: null,
    model,
    output: status === "completed" ? items : [],
    parallel_tool_calls: true,
    previous_response_id: null,
    reasoning: { effort: null, summary: null },
    store: false,
    temperature: 1,
    text: { format: { type: "text" } },
    tool_choice: "auto",
    tools: [],
    top_p: 1,
    truncation: "disabled",
    usage:
      status === "completed"
        ? {
            input_tokens: usage.inputTokens,
            input_tokens_details: { cached_tokens: usage.cachedTokens },
            output_tokens: usage.outputTokens,
            output_tokens_details: { reasoning_tokens: usage.reasoningTokens },
            total_tokens: usage.inputTokens + usage.outputTokens,
          }
        : null,
    metadata: {},
  };
}

async function streamResponse(
  res: ServerResponse,
  model: string,
  reply: Exclude<FakeReply, { kind: "error" }>,
  delay: number,
): Promise<void> {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  let sequence = 0;
  async function send(type: string, data: Record<string, unknown>): Promise<void> {
    await sleep(delay);
    const event = { type, sequence_number: sequence++, ...data };
    res.write(`event: ${type}\ndata: ${JSON.stringify(event)}\n\n`);
  }
  const items = responseItems(reply);
  const id = `resp_${randomUUID().replaceAll("-", "")}`;
  await send("response.created", {
    response: responseObject(model, reply, "in_progress", items, id),
  });
  await send("response.in_progress", {
    response: responseObject(model, reply, "in_progress", items, id),
  });
  for (const [outputIndex, item] of items.entries()) {
    if (item.type === "message") {
      const text = (item.content as { text: string }[])[0]?.text ?? "";
      await send("response.output_item.added", {
        output_index: outputIndex,
        item: { ...item, status: "in_progress", content: [] },
      });
      const emptyPart = { type: "output_text", text: "", annotations: [], logprobs: [] };
      await send("response.content_part.added", {
        item_id: item.id,
        output_index: outputIndex,
        content_index: 0,
        part: emptyPart,
      });
      for (const piece of pieces(text)) {
        await send("response.output_text.delta", {
          item_id: item.id,
          output_index: outputIndex,
          content_index: 0,
          delta: piece,
          logprobs: [],
        });
      }
      await send("response.output_text.done", {
        item_id: item.id,
        output_index: outputIndex,
        content_index: 0,
        text,
        logprobs: [],
      });
      await send("response.content_part.done", {
        item_id: item.id,
        output_index: outputIndex,
        content_index: 0,
        part: { ...emptyPart, text },
      });
    } else {
      const args = String(item.arguments);
      await send("response.output_item.added", {
        output_index: outputIndex,
        item: { ...item, arguments: "", status: "in_progress" },
      });
      await send("response.function_call_arguments.delta", {
        item_id: item.id,
        output_index: outputIndex,
        delta: args,
      });
      await send("response.function_call_arguments.done", {
        item_id: item.id,
        output_index: outputIndex,
        arguments: args,
      });
    }
    await send("response.output_item.done", { output_index: outputIndex, item });
  }
  const final = responseObject(model, reply, "completed", items, id);
  await send(final.status === "incomplete" ? "response.incomplete" : "response.completed", {
    response: final,
  });
  res.end();
}
