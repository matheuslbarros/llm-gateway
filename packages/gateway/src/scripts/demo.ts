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
import { createAlerter } from "../services/alerts.ts";
import { DEFAULT_SETTINGS } from "../services/issues.ts";
import { savePrice } from "../services/prices.ts";
import { createProject } from "../services/projects.ts";
import { createRecorder } from "../services/recorder.ts";
import { DEFAULT_RELIABILITY } from "../services/reliability.ts";
import { parseRoutes } from "../services/routing.ts";

const PORT = Number(process.env.PORT ?? 4000);
const MODEL = "demo-model-mini";
const CLAUDE = "claude-demo-model";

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
  // Session 3: rate limited once; the gateway waits and tries again.
  { kind: "error", status: 429, message: "Rate limit reached for requests. Try again in 2s." },
  {
    kind: "text",
    text: "Here's a short summary of the README: it explains how to run the harness.",
  },
  // Session 4: the "smart" alias. OpenAI is overloaded on every try, so Claude answers.
  { kind: "error", status: 503, message: "The server is overloaded." },
  { kind: "error", status: 503, message: "The server is overloaded." },
  { kind: "error", status: 503, message: "The server is overloaded." },
  {
    kind: "tool_calls",
    calls: [{ name: "read_file", arguments: JSON.stringify({ path: "CHANGELOG.md" }) }],
    thinking: "The user wants the latest release notes. I'll read the changelog first.",
    usage: { inputTokens: 2400, cacheWriteTokens: 2000, outputTokens: 80 },
  },
  {
    kind: "text",
    text: "Version 0.4 added Anthropic support and retries with fallback.",
    usage: { inputTokens: 2600, cachedTokens: 2000, outputTokens: 30 },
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
  read_file_changelog: ["## 0.4\n- Anthropic support\n- Retries and fallback"],
  web_search: [
    "Error: TAVILY_API_KEY is not set",
    "Error: TAVILY_API_KEY is not set",
    "Error: TAVILY_API_KEY is not set",
  ],
};

/** How often the demo adds a call once its sample sessions are in, and how many it adds. */
const LIVE_EVERY_MS = 10_000;
const LIVE_CALLS = 60;

async function main(): Promise<void> {
  const fake = await startFakeProvider({ script, eventDelayMs: 25 });
  const store = createMemoryStore();
  const recorder = createRecorder(store);
  createAlerter(store, recorder.live);
  const app = createApp({
    store,
    recorder,
    storeName: "memory",
    providers: [
      { name: "openai", baseUrl: fake.url, apiKey: "fake" },
      { name: "anthropic", baseUrl: fake.url, apiKey: "fake" },
      { name: "openrouter", baseUrl: fake.url, apiKey: "fake" },
    ],
    routes: parseRoutes({ aliases: { smart: [`openai/${MODEL}`, `anthropic/${CLAUDE}`] } }),
    reliability: { ...DEFAULT_RELIABILITY, retryBaseMs: 200 },
  });
  await new Promise<void>((resolve) => app.listen(PORT, "127.0.0.1", () => resolve()));
  const { project, key } = await createProject(store, "Demo agent");
  // A low limit so the sample sessions raise a cost alert next to the serious-issue ones.
  await store.projects.updateSettings(project.id, {
    ...DEFAULT_SETTINGS,
    alerts: { timeZone: "UTC", seriousIssues: true, sessionCostUsd: 0.001 },
  });
  await savePrice(store, {
    model: MODEL,
    inputPerMillion: 0.2,
    cachedInputPerMillion: 0.02,
    cacheWritePerMillion: 0.2,
    outputPerMillion: 1.25,
    effectiveFrom: "2000-01-01",
  });
  await savePrice(store, {
    model: CLAUDE,
    inputPerMillion: 2,
    cachedInputPerMillion: 0.2,
    cacheWritePerMillion: 2.5,
    outputPerMillion: 10,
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

  /** Reports the app's own steps, the way an agent harness would after each tool run. */
  async function report(cacheKey: string, events: Item[]): Promise<void> {
    await fetch(`http://127.0.0.1:${PORT}/v1/events`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ session: cacheKey, sessionSource: "cache_key", events }),
    });
  }

  /**
   * Plays one agent turn: call, run the tools it asks for, send results, until it answers.
   * With `reportSteps`, it also sends each tool run's exact times to /v1/events.
   */
  async function agentTurn(input: Item[], cacheKey: string, reportSteps = false): Promise<void> {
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
        const startedAt = new Date();
        await sleep(120 + Math.random() * 500);
        const result = toolResults[String(call.name)]?.shift() ?? "ok";
        input.push({ type: "function_call_output", call_id: call.call_id, output: result });
        if (reportSteps) {
          const failed = result.startsWith("Error") || result.includes("FAILED");
          await report(cacheKey, [
            {
              name: call.name,
              toolCallId: call.call_id,
              startedAt: startedAt.toISOString(),
              endedAt: new Date().toISOString(),
              status: failed ? "error" : "ok",
              ...(failed ? { error: result.split("\n")[0] } : {}),
            },
          ]);
        }
      }
    }
  }

  // Session 1 reports its steps to /v1/events, so its tool times are exact.
  const session1: Item[] = [{ role: "user", content: "The add test fails. Can you fix calc.py?" }];
  const contextStart = new Date();
  await sleep(180);
  await report("agent-harness-demo-1", [
    {
      name: "load project memory",
      startedAt: contextStart.toISOString(),
      endedAt: new Date().toISOString(),
      attributes: { files: 3, source: "AGENTS.md" },
    },
  ]);
  await agentTurn(session1, "agent-harness-demo-1", true);
  const approvalStart = new Date();
  await sleep(800);
  await report("agent-harness-demo-1", [
    {
      name: "wait for the user",
      startedAt: approvalStart.toISOString(),
      endedAt: new Date().toISOString(),
    },
  ]);
  session1.push({ role: "user", content: "Now add a test for dividing by zero." });
  await agentTurn(session1, "agent-harness-demo-1", true);

  await agentTurn(
    [{ role: "user", content: "Look up how pytest fixture scopes work." }],
    "agent-harness-demo-2",
  );

  const chat = {
    model: MODEL,
    messages: [{ role: "user", content: "Summarize the README in one line." }],
  };
  await post("/chat/completions", chat, { "x-gateway-session": "readme-summary" });

  // Session 4: a Chat Completions client asks for the "smart" alias and gets Claude.
  const messages: Item[] = [
    { role: "system", content: "You answer questions about this repository." },
    { role: "user", content: "What changed in the last release?" },
  ];
  const first = await post(
    "/chat/completions",
    { model: "smart", messages },
    { "x-gateway-session": "release-notes" },
  );
  const reply = ((first.choices as Item[] | undefined)?.[0]?.message ?? {}) as Item;
  const toolCall = ((reply.tool_calls as Item[] | undefined) ?? [])[0];
  messages.push(reply);
  await sleep(300);
  messages.push({
    role: "tool",
    tool_call_id: toolCall?.id,
    content: toolResults.read_file_changelog?.[0] ?? "",
  });
  await post(
    "/chat/completions",
    { model: `anthropic/${CLAUDE}`, messages },
    { "x-gateway-session": "release-notes" },
  );

  await recorder.idle();
  console.log(`Recorded 4 sessions in project "${project.name}".`);
  console.log("Run `npm run dashboard` and open http://localhost:3000. Ctrl+C stops the demo.");

  // A slow trickle of calls into one more session, so the dashboard's live updates have
  // something to show. It stops after a while so a forgotten demo goes quiet.
  const liveMessages: Item[] = [{ role: "user", content: "Keep an eye on the nightly build." }];
  console.log(
    `Adding a call to the "Keep an eye on the nightly build" session every ${LIVE_EVERY_MS / 1000}s.`,
  );
  for (let index = 0; index < LIVE_CALLS; index += 1) {
    await sleep(LIVE_EVERY_MS);
    const answer = await post(
      "/chat/completions",
      { model: MODEL, messages: liveMessages },
      { "x-gateway-session": "nightly-build" },
    );
    const message = ((answer.choices as Item[] | undefined)?.[0]?.message ?? {}) as Item;
    liveMessages.push(message, { role: "user", content: `Check ${index + 2}: anything new?` });
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
