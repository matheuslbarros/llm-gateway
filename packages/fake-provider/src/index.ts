/**
 * A scripted HTTP server that answers like the OpenAI Chat Completions and Responses APIs and
 * the Anthropic Messages API, streamed or not. Tests and the demo data script point the gateway at it so nothing calls a
 * real provider.
 */
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeUsage {
  readonly inputTokens: number;
  readonly cachedTokens: number;
  /** Anthropic only: input tokens written to the cache. */
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
}

export interface FakeToolCall {
  readonly name: string;
  readonly arguments: string;
}

interface ReplyTiming {
  /** Wait this long before sending any header, to test timeouts. */
  readonly delayMs?: number;
}

export type FakeReply = ReplyTiming &
  (
    | {
        readonly kind: "text";
        readonly text: string;
        readonly usage?: Partial<FakeUsage>;
        /** Ends the answer as if it hit the output token limit. */
        readonly cutOff?: boolean;
        /** Anthropic only: a thinking block before the answer. */
        readonly thinking?: string;
      }
    | {
        readonly kind: "tool_calls";
        readonly calls: readonly FakeToolCall[];
        readonly text?: string;
        readonly usage?: Partial<FakeUsage>;
        readonly thinking?: string;
      }
    | {
        readonly kind: "error";
        readonly status: number;
        readonly message: string;
        /** Extra response headers, such as `retry-after`. */
        readonly headers?: Readonly<Record<string, string>>;
      }
    /** Closes the connection without answering. */
    | { readonly kind: "disconnect" }
  );

type AnswerReply = Extract<FakeReply, { kind: "text" | "tool_calls" }>;

export type FakeApi = "chat.completions" | "responses" | "messages";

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
  cacheWriteTokens: 0,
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
    const api = API_PATHS[path ?? ""];
    if (req.method !== "POST" || !api) {
      sendJson(res, 404, { error: { message: `No route for ${req.method} ${path}` } });
      return;
    }
    const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
    const request: FakeRequest = { api, body, headers: req.headers };
    requests.push(request);
    const reply = nextReply(request);
    await sleep(reply.delayMs ?? 0);
    if (res.destroyed) return;
    if (reply.kind === "disconnect") {
      req.socket.destroy();
      return;
    }
    if (reply.kind === "error") {
      const errorBody =
        api === "messages"
          ? { type: "error", error: { type: "fake_error", message: reply.message } }
          : { error: { message: reply.message, type: "fake_error", param: null, code: null } };
      sendJson(res, reply.status, errorBody, reply.headers);
      return;
    }
    const model = typeof body.model === "string" ? body.model : "fake-model";
    if (api === "messages") {
      if (body.stream === true) await streamMessage(res, model, reply, delay);
      else sendJson(res, 200, anthropicMessage(model, reply));
      return;
    }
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

const API_PATHS: Record<string, FakeApi> = {
  "/v1/chat/completions": "chat.completions",
  "/v1/responses": "responses",
  "/v1/messages": "messages",
};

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

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
): void {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

function usageOf(reply: AnswerReply): FakeUsage {
  return { ...DEFAULT_USAGE, ...reply.usage };
}

/** Splits text into a few pieces so a stream has more than one delta. */
function pieces(text: string): string[] {
  const words = text.split(/(?<= )/);
  return words.length > 0 ? words : [text];
}

function finishReason(reply: AnswerReply): string {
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

function chatCompletion(model: string, reply: AnswerReply) {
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
  reply: AnswerReply,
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

function responseItems(reply: AnswerReply): ResponseItem[] {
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
  reply: AnswerReply,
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
  reply: AnswerReply,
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

// ---------------------------------------------------------------- Anthropic Messages

function anthropicUsage(usage: FakeUsage) {
  return {
    input_tokens: Math.max(0, usage.inputTokens - usage.cachedTokens - usage.cacheWriteTokens),
    cache_read_input_tokens: usage.cachedTokens,
    cache_creation_input_tokens: usage.cacheWriteTokens,
    output_tokens: usage.outputTokens,
  };
}

function stopReason(reply: AnswerReply): string {
  if (reply.kind === "tool_calls") return "tool_use";
  return reply.cutOff ? "max_tokens" : "end_turn";
}

function parseArguments(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

function contentBlocks(reply: AnswerReply): Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = [];
  if (reply.thinking) {
    blocks.push({ type: "thinking", thinking: reply.thinking, signature: `sig_${randomUUID()}` });
  }
  if (reply.text) blocks.push({ type: "text", text: reply.text });
  if (reply.kind === "tool_calls") {
    for (const call of reply.calls) {
      blocks.push({
        type: "tool_use",
        id: `toolu_${randomUUID().replaceAll("-", "").slice(0, 20)}`,
        name: call.name,
        input: parseArguments(call.arguments),
      });
    }
  }
  return blocks;
}

function anthropicMessage(model: string, reply: AnswerReply, content = contentBlocks(reply)) {
  return {
    id: `msg_${randomUUID().replaceAll("-", "")}`,
    type: "message",
    role: "assistant",
    model,
    content,
    stop_reason: stopReason(reply),
    stop_sequence: null,
    usage: anthropicUsage(usageOf(reply)),
  };
}

async function streamMessage(
  res: ServerResponse,
  model: string,
  reply: AnswerReply,
  delay: number,
): Promise<void> {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  async function send(type: string, data: Record<string, unknown>): Promise<void> {
    await sleep(delay);
    res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  }
  const blocks = contentBlocks(reply);
  const usage = anthropicUsage(usageOf(reply));
  const start = anthropicMessage(model, reply, []);
  await send("message_start", {
    message: { ...start, stop_reason: null, usage: { ...usage, output_tokens: 1 } },
  });
  await send("ping", {});
  for (const [index, block] of blocks.entries()) {
    if (block.type === "thinking") {
      await send("content_block_start", {
        index,
        content_block: { type: "thinking", thinking: "", signature: "" },
      });
      await send("content_block_delta", {
        index,
        delta: { type: "thinking_delta", thinking: block.thinking },
      });
      await send("content_block_delta", {
        index,
        delta: { type: "signature_delta", signature: block.signature },
      });
    } else if (block.type === "text") {
      await send("content_block_start", { index, content_block: { type: "text", text: "" } });
      for (const piece of pieces(String(block.text))) {
        await send("content_block_delta", { index, delta: { type: "text_delta", text: piece } });
      }
    } else {
      await send("content_block_start", {
        index,
        content_block: { type: "tool_use", id: block.id, name: block.name, input: {} },
      });
      const json = JSON.stringify(block.input);
      const half = Math.ceil(json.length / 2);
      for (const part of [json.slice(0, half), json.slice(half)]) {
        if (!part) continue;
        await send("content_block_delta", {
          index,
          delta: { type: "input_json_delta", partial_json: part },
        });
      }
    }
    await send("content_block_stop", { index });
  }
  await send("message_delta", {
    delta: { stop_reason: stopReason(reply), stop_sequence: null },
    usage: { output_tokens: usage.output_tokens },
  });
  await send("message_stop", {});
  res.end();
}
