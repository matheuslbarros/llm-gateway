import type {
  CallAttempt,
  CallSummary,
  IssuesReport,
  ProjectSettings,
  SessionDetail,
  SessionSummary,
  ToolStep,
} from "@llm-gateway/shared";
import type OpenAI from "openai";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "../src/repos/memory.ts";
import { costlySessions, DEFAULT_SETTINGS, detectSessionIssues } from "../src/services/issues.ts";
import { pruneOldSessions } from "../src/services/retention.ts";
import { startGateway, type TestGateway } from "./helpers.ts";

const T = DEFAULT_SETTINGS.thresholds;
const session = { id: "ses_1", projectId: "prj_1", title: "Fix the build" };

let gateway: TestGateway | undefined;
afterEach(async () => {
  await gateway?.close();
  gateway = undefined;
});

let n = 0;
function call(overrides: Partial<CallSummary> = {}): CallSummary {
  n += 1;
  return {
    id: `call_${n}`,
    projectId: "prj_1",
    sessionId: "ses_1",
    api: "chat.completions",
    provider: "openai",
    requestedModel: "gpt-test",
    model: "gpt-test",
    stream: false,
    status: "ok",
    httpStatus: 200,
    startedAt: `2026-12-14T10:00:${String(n % 60).padStart(2, "0")}.000Z`,
    endedAt: `2026-12-14T10:00:${String(n % 60).padStart(2, "0")}.500Z`,
    latencyMs: 500,
    turn: 1,
    sequence: n,
    messageCount: 2,
    toolCalls: [],
    ...overrides,
  };
}

function step(overrides: Partial<ToolStep> = {}): ToolStep {
  n += 1;
  return {
    id: `step_${n}`,
    projectId: "prj_1",
    sessionId: "ses_1",
    toolCallId: `tc_${n}`,
    name: "read_file",
    arguments: '{"path":"a.ts"}',
    turn: 1,
    requestedByCallId: `call_${n}`,
    startedAt: `2026-12-14T10:01:${String(n % 60).padStart(2, "0")}.000Z`,
    result: "ok",
    looksLikeError: false,
    ...overrides,
  };
}

const usage = (input: number, cached: number, output = 10) => ({
  inputTokens: input,
  cachedInputTokens: cached,
  cacheWriteTokens: 0,
  outputTokens: output,
  reasoningTokens: 0,
});

function kinds(input: { calls?: CallSummary[]; toolSteps?: ToolStep[] }, prices = []) {
  return detectSessionIssues(
    { session, calls: input.calls ?? [], toolSteps: input.toolSteps ?? [] },
    T,
    prices,
  ).map((issue) => issue.kind);
}

describe("issue checks", () => {
  it("flags the same tool with the same arguments three times in one turn", () => {
    const steps = [
      step({ arguments: '{"path":"a.ts","lines":10}' }),
      step({ arguments: '{ "lines": 10, "path": "a.ts" }' }),
      step({ arguments: '{"lines":10,"path":"a.ts"}' }),
      step({ arguments: '{"path":"b.ts"}' }),
    ];
    const issues = detectSessionIssues({ session, calls: [], toolSteps: steps }, T, []);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      kind: "tool_loop",
      severity: "serious",
      turn: 1,
      callId: steps[2]?.requestedByCallId,
      sessionTitle: "Fix the build",
    });
    expect(issues[0]?.message).toBe("read_file ran 3 times with the same arguments in turn 1.");
  });

  it("doesn't count repeats spread over different turns", () => {
    expect(kinds({ toolSteps: [step(), step({ turn: 2 }), step({ turn: 3 })] })).toEqual([]);
  });

  it("flags a run of tool results that look like errors, but not when one works in between", () => {
    const failing = () => step({ looksLikeError: true, arguments: `{"n":${n}}` });
    expect(kinds({ toolSteps: [failing(), failing(), failing()] })).toEqual(["tool_error_streak"]);
    expect(kinds({ toolSteps: [failing(), failing(), step(), failing()] })).toEqual([]);
  });

  it("flags a turn with more model calls than the limit", () => {
    const calls = Array.from({ length: T.runawayTurnCalls + 1 }, () => call({ turn: 2 }));
    const issues = detectSessionIssues({ session, calls, toolSteps: [] }, T, []);
    expect(issues.map((i) => i.kind)).toEqual(["runaway_turn"]);
    expect(issues[0]?.callId).toBe(calls[T.runawayTurnCalls]?.id);
  });

  it("adds up failed tries across the session for a retry storm", () => {
    const failed = (count: number): CallAttempt[] => [
      ...Array.from({ length: count }, () => ({
        provider: "openai" as const,
        model: "gpt-test",
        startedAt: "2026-12-14T10:00:00.000Z",
        latencyMs: 10,
        outcome: "retryable_error" as const,
        httpStatus: 503,
      })),
      {
        provider: "openai",
        model: "gpt-test",
        startedAt: "2026-12-14T10:00:01.000Z",
        latencyMs: 10,
        outcome: "ok",
      },
    ];
    const issues = detectSessionIssues(
      {
        session,
        calls: [call({ attempts: failed(2) }), call({ attempts: failed(3) })],
        toolSteps: [],
      },
      T,
      [],
    );
    expect(issues[0]?.message).toBe("5 tries failed with a 429, 5xx or timeout, across 2 calls.");
    expect(kinds({ calls: [call({ attempts: failed(4) })] })).toEqual([]);
  });

  it("flags answers cut off at the token limit, from any API", () => {
    expect(
      kinds({
        calls: [
          call({ finishReason: "length" }),
          call({ finishReason: "max_tokens" }),
          call({ finishReason: "stop" }),
        ],
      }),
    ).toEqual(["cut_off", "cut_off"]);
  });

  it("flags input over 80% of the context window, only when the window is known", () => {
    const calls = [call({ usage: usage(170_000, 0) })];
    const price = {
      model: "gpt-test",
      inputPerMillion: 1,
      cachedInputPerMillion: 0.1,
      cacheWritePerMillion: 1,
      outputPerMillion: 2,
      effectiveFrom: "2000-01-01",
    };
    expect(kinds({ calls }, [price] as never)).toEqual([]);
    const issues = detectSessionIssues({ session, calls, toolSteps: [] }, T, [
      { ...price, contextWindow: 200_000 },
    ]);
    expect(issues[0]?.message).toBe("Input reached 85% of gpt-test's 200k-token context window.");
  });

  it("flags a lost prompt cache, but not a prompt that got shorter", () => {
    expect(
      kinds({ calls: [call({ usage: usage(10_000, 8_000) }), call({ usage: usage(11_000, 0) })] }),
    ).toEqual(["cache_drop"]);
    expect(
      kinds({ calls: [call({ usage: usage(10_000, 8_000) }), call({ usage: usage(3_000, 0) })] }),
    ).toEqual([]);
  });

  it("flags sessions far above the project's median cost once there are enough sessions", () => {
    const summary = (id: string, costUsd: number): SessionSummary => ({
      id,
      projectId: "prj_1",
      source: "header",
      title: id,
      firstAt: "2026-12-14T10:00:00.000Z",
      lastAt: "2026-12-14T11:00:00.000Z",
      callCount: 1,
      turnCount: 1,
      errorCount: 0,
      toolStepCount: 0,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      costUsd,
      unpricedCallCount: 0,
      models: [],
    });
    const sessions = [0.1, 0.12, 0.09, 0.11, 0.1].map((cost, i) => summary(`s${i}`, cost));
    expect(costlySessions(sessions.slice(0, 4), T)).toEqual([]);
    const issues = costlySessions([...sessions, summary("big", 0.5)], T);
    expect(issues.map((i) => i.sessionId)).toEqual(["big"]);
    expect(issues[0]?.message).toContain("4.8 times the project's median");
  });
});

describe("retention", () => {
  it("deletes whole sessions older than the project's retention, with their calls and bodies", async () => {
    const store = createMemoryStore();
    await store.projects.create({
      id: "prj_1",
      name: "p",
      createdAt: "2026-01-01T00:00:00.000Z",
      keyPrefix: "gw_x",
      keyHash: "h",
      settings: { ...DEFAULT_SETTINGS, retentionDays: 7 },
    });
    async function add(sessionId: string, at: string): Promise<void> {
      await store.sessions.applyCall({
        sessionId,
        projectId: "prj_1",
        key: sessionId,
        source: "header",
        title: sessionId,
        at,
        turn: 1,
        model: "m",
        inputTokens: 1,
        cachedInputTokens: 0,
        outputTokens: 1,
        costUsd: 0,
        unpriced: false,
        isError: false,
        newToolSteps: 1,
      });
      const c = call({ sessionId, startedAt: at });
      await store.calls.insert(c);
      await store.bodies.insert({ callId: c.id, request: {}, response: {}, input: [], output: [] });
      await store.toolSteps.insertMany([step({ sessionId })]);
    }
    await add("old", "2026-12-01T00:00:00.000Z");
    await add("new", "2026-12-13T00:00:00.000Z");

    const deleted = await pruneOldSessions(store, new Date("2026-12-14T00:00:00.000Z"));

    expect(deleted).toBe(1);
    expect(await store.sessions.findById("old")).toBeUndefined();
    expect(await store.calls.listBySession("old")).toEqual([]);
    expect(await store.toolSteps.listBySession("old")).toEqual([]);
    const kept = await store.calls.listBySession("new");
    expect(kept).toHaveLength(1);
    expect(await store.bodies.findByCallId(kept[0]?.id ?? "")).toBeDefined();
  });
});

describe("issues API", () => {
  /** One user turn where the model asks for the same file three times. */
  async function loopingSession(client: OpenAI): Promise<void> {
    const messages: OpenAI.ChatCompletionMessageParam[] = [
      { role: "user", content: "Why does the build fail?" },
    ];
    for (let i = 0; i < 4; i += 1) {
      const completion = await client.chat.completions.create({ model: "gpt-test", messages });
      const message = completion.choices[0]?.message;
      if (!message?.tool_calls?.length) break;
      messages.push(message);
      for (const toolCall of message.tool_calls) {
        messages.push({ role: "tool", tool_call_id: toolCall.id, content: "same contents" });
      }
    }
  }

  it("lists issues found in recent sessions and shows them on the session", async () => {
    let asked = 0;
    gateway = await startGateway({
      reply: () => {
        asked += 1;
        return asked <= 3
          ? { kind: "tool_calls", calls: [{ name: "read_file", arguments: '{"path":"a.ts"}' }] }
          : { kind: "text", text: "Found it." };
      },
    });
    await loopingSession(gateway.client({ "x-gateway-session": "loop-1" }));
    await gateway.recorder.idle();

    const res = await request(gateway.app).get(`/api/projects/${gateway.project.id}/issues?days=1`);
    expect(res.status).toBe(200);
    const report = res.body as IssuesReport;
    expect(report.issues.map((i) => i.kind)).toEqual(["tool_loop"]);
    expect(report.counts.find((c) => c.kind === "tool_loop")?.count).toBe(1);
    expect(report.counts).toHaveLength(8);

    const sessionRes = await request(gateway.app).get(
      `/api/sessions/${report.issues[0]?.sessionId}`,
    );
    expect((sessionRes.body as SessionDetail).issues.map((i) => i.kind)).toEqual(["tool_loop"]);
  });

  it("uses the project's own thresholds once they are saved", async () => {
    gateway = await startGateway();
    const path = `/api/projects/${gateway.project.id}/settings`;
    const defaults = (await request(gateway.app).get(path)).body as ProjectSettings;
    expect(defaults).toEqual(DEFAULT_SETTINGS);

    const changed = {
      ...defaults,
      thresholds: { ...defaults.thresholds, toolLoopRepeats: 5 },
      retentionDays: 90,
    };
    expect((await request(gateway.app).put(path).send(changed)).status).toBe(200);
    expect((await request(gateway.app).get(path)).body).toEqual(changed);
    expect(
      (
        await request(gateway.app)
          .put(path)
          .send({ ...changed, retentionDays: 0 })
      ).status,
    ).toBe(400);
  });
});
