/**
 * Runs the gateway with a memory store in front of the fake provider, then plays a few made-up
 * agent sessions through it, so the dashboard has something to show without an API key.
 *
 * Usage: npm run demo, then npm run dashboard in a second terminal.
 * The model names and prices here are invented for the demo.
 */
import { type FakeReply, startFakeProvider } from "@llm-gateway/fake-provider";
import { createApp } from "../app.ts";
import { createMemoryStore } from "../repos/memory.ts";
import { savePrice } from "../services/prices.ts";
import { createProject } from "../services/projects.ts";
import { createRecorder } from "../services/recorder.ts";

const PORT = Number(process.env.PORT ?? 4000);
const MODEL = "demo-model-mini";

type Item = Record<string, unknown>;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function calls(...list: [string, Record<string, unknown>][]): FakeReply {
  return {
    kind: "tool_calls",
    calls: list.map(([name, args]) => ({ name, arguments: JSON.stringify(args) })),
  };
}

/** Replies for the sessions below, in the order the calls happen. */
const script: FakeReply[] = [
  // Session 1, turn 1: fix a failing test.
  calls(["read_file", { path: "calc.py" }], ["glob", { pattern: "tests/**/*.py" }]),
  calls(["run_command", { command: "pytest -q" }]),
  calls(["edit_file", { path: "calc.py", old: "a - b", new: "a + b" }]),
  calls(["run_command", { command: "pytest -q" }]),
  {
    kind: "text",
    text: "Fixed it: `add` subtracted instead of adding. All 4 tests pass now.",
    usage: { inputTokens: 5200, cachedTokens: 4600, outputTokens: 60 },
  },
  // Session 1, turn 2.
  calls(["write_file", { path: "tests/test_divide.py", content: "def test_zero(): ..." }]),
  {
    kind: "text",
    text: "Added tests/test_divide.py with a test that dividing by zero raises ValueError.",
    usage: { inputTokens: 6100, cachedTokens: 5800, outputTokens: 45 },
  },
  // Session 2: a search that keeps failing the same way.
  calls(["web_search", { query: "pytest fixtures scope" }]),
  calls(["web_search", { query: "pytest fixtures scope" }]),
  calls(["web_search", { query: "pytest fixtures scope" }]),
  {
    kind: "text",
    text: "I couldn't reach the search service, so here is what I know about fixture scopes: function, class, module, package and session…",
    usage: { inputTokens: 3000, outputTokens: 4096 },
    cutOff: true,
  },
  // Session 3: rate limited once, then fine.
  { kind: "error", status: 429, message: "Rate limit reached for requests. Try again in 2s." },
  {
    kind: "text",
    text: "Here's a short summary of the README: it explains how to run the harness.",
  },
];

const toolResults: Record<string, string[]> = {
  read_file: ["def add(a, b):\n    return a - b\n"],
  glob: ["tests/test_calc.py"],
  run_command: [
    "FAILED tests/test_calc.py::test_add - assert -1 == 3\n1 failed, 3 passed",
    "4 passed in 0.03s",
  ],
  edit_file: ["Edited calc.py (1 change)"],
  write_file: ["Wrote tests/test_divide.py"],
  web_search: [
    "Error: TAVILY_API_KEY is not set",
    "Error: TAVILY_API_KEY is not set",
    "Error: TAVILY_API_KEY is not set",
  ],
};

async function main(): Promise<void> {
  const fake = await startFakeProvider({ script, eventDelayMs: 25 });
  const store = createMemoryStore();
  const recorder = createRecorder(store);
  const app = createApp({
    store,
    recorder,
    storeName: "memory",
    upstream: { name: "openai", baseUrl: fake.url, apiKey: "fake" },
  });
  await new Promise<void>((resolve) => app.listen(PORT, "127.0.0.1", () => resolve()));
  const { project, key } = await createProject(store, "Demo agent");
  await savePrice(store, {
    model: MODEL,
    inputPerMillion: 0.2,
    cachedInputPerMillion: 0.02,
    cacheWritePerMillion: 0.2,
    outputPerMillion: 1.25,
    effectiveFrom: "2000-01-01",
  });
  console.log(`Demo gateway on http://127.0.0.1:${PORT} with made-up data.`);

  async function post(
    path: string,
    body: Item,
    headers: Record<string, string> = {},
  ): Promise<Item> {
    const response = await fetch(`http://127.0.0.1:${PORT}/v1${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    if (!response.ok) return { error: text };
    if (!body.stream) return JSON.parse(text) as Item;
    const completed = text
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => JSON.parse(line.slice(6)) as Item)
      .find((event) => event.type === "response.completed" || event.type === "response.incomplete");
    return (completed?.response ?? {}) as Item;
  }

  /** Plays one agent turn: call, run the tools it asks for, send results, until it answers. */
  async function agentTurn(input: Item[], cacheKey: string): Promise<void> {
    for (;;) {
      const response = await post("/responses", {
        model: MODEL,
        instructions: "You are a coding agent working in a small Python project.",
        input,
        stream: true,
        store: false,
        prompt_cache_key: cacheKey,
      });
      const output = (response.output ?? []) as Item[];
      input.push(...output);
      const toolCalls = output.filter((item) => item.type === "function_call");
      if (toolCalls.length === 0) return;
      for (const call of toolCalls) {
        await sleep(120 + Math.random() * 500);
        const result = toolResults[String(call.name)]?.shift() ?? "ok";
        input.push({ type: "function_call_output", call_id: call.call_id, output: result });
      }
    }
  }

  const session1: Item[] = [{ role: "user", content: "The add test fails. Can you fix calc.py?" }];
  await agentTurn(session1, "agent-harness-demo-1");
  await sleep(800);
  session1.push({ role: "user", content: "Now add a test for dividing by zero." });
  await agentTurn(session1, "agent-harness-demo-1");

  await agentTurn(
    [{ role: "user", content: "Look up how pytest fixture scopes work." }],
    "agent-harness-demo-2",
  );

  const chat = {
    model: MODEL,
    messages: [{ role: "user", content: "Summarize the README in one line." }],
  };
  await post("/chat/completions", chat, { "x-gateway-session": "readme-summary" });
  await sleep(400);
  await post("/chat/completions", chat, { "x-gateway-session": "readme-summary" });

  await recorder.idle();
  console.log(`Recorded 3 sessions in project "${project.name}".`);
  console.log("Run `npm run dashboard` and open http://localhost:3000. Ctrl+C stops the demo.");
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
