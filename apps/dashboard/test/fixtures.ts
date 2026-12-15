import type { CallSummary, SessionDetail, ToolStep } from "@llm-gateway/shared";

const T0 = Date.parse("2026-12-12T10:00:00.000Z");
const at = (ms: number) => new Date(T0 + ms).toISOString();

export function call(
  overrides: Partial<CallSummary> & Pick<CallSummary, "id" | "sequence">,
): CallSummary {
  return {
    projectId: "prj_1",
    sessionId: "ses_1",
    api: "responses",
    provider: "openai",
    requestedModel: "demo-model",
    model: "demo-model",
    stream: true,
    status: "ok",
    httpStatus: 200,
    startedAt: at(0),
    endedAt: at(1000),
    latencyMs: 1000,
    turn: 1,
    messageCount: 2,
    toolCalls: [],
    ...overrides,
  };
}

export function step(
  overrides: Partial<ToolStep> & Pick<ToolStep, "id" | "requestedByCallId">,
): ToolStep {
  return {
    projectId: "prj_1",
    sessionId: "ses_1",
    toolCallId: `tc_${overrides.id}`,
    name: "read_file",
    arguments: '{"path":"a.md"}',
    turn: 1,
    startedAt: at(1000),
    looksLikeError: false,
    ...overrides,
  };
}

/** Two turns: a call that asks for two tools, the call with their results, then a failed call. */
export function sampleSession(): SessionDetail {
  return {
    session: {
      id: "ses_1",
      projectId: "prj_1",
      source: "cache_key",
      title: "Fix the test",
      firstAt: at(0),
      lastAt: at(3000),
      callCount: 3,
      turnCount: 2,
      errorCount: 1,
      toolStepCount: 2,
      inputTokens: 300,
      cachedInputTokens: 100,
      outputTokens: 50,
      costUsd: 0.01,
      unpricedCallCount: 0,
      models: ["demo-model"],
    },
    calls: [
      call({ id: "call_a", sequence: 1, lastUserText: "Fix the test", finishReason: "tool_calls" }),
      call({
        id: "call_b",
        sequence: 2,
        startedAt: at(1500),
        endedAt: at(2000),
        lastUserText: "Fix the test",
      }),
      call({
        id: "call_c",
        sequence: 3,
        turn: 2,
        status: "error",
        httpStatus: 429,
        startedAt: at(2500),
        endedAt: at(3000),
        lastUserText: "And the docs?",
      }),
    ],
    toolSteps: [
      step({
        id: "step_1",
        requestedByCallId: "call_a",
        resolvedByCallId: "call_b",
        endedAt: at(1500),
        durationMs: 500,
        result: "hello",
      }),
      step({
        id: "step_2",
        requestedByCallId: "call_a",
        name: "run_command",
        looksLikeError: true,
      }),
    ],
    events: [],
    issues: [],
  };
}
