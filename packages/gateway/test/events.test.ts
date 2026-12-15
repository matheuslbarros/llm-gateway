import type { SessionDetail, StepEvent, ToolStep } from "@llm-gateway/shared";
import type OpenAI from "openai";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { mergeToolEvents } from "../src/services/events.ts";
import { startGateway, type TestGateway } from "./helpers.ts";

function step(overrides: Partial<ToolStep> = {}): ToolStep {
  return {
    id: "step_1",
    projectId: "prj_1",
    sessionId: "ses_1",
    toolCallId: "tc_1",
    name: "read_file",
    arguments: "{}",
    turn: 1,
    requestedByCallId: "call_1",
    resolvedByCallId: "call_2",
    startedAt: "2026-12-15T10:00:01.000Z",
    endedAt: "2026-12-15T10:00:09.000Z",
    durationMs: 8000,
    result: "Error: nothing here",
    looksLikeError: true,
    ...overrides,
  };
}

function event(overrides: Partial<StepEvent> = {}): StepEvent {
  return {
    id: "evt_1",
    projectId: "prj_1",
    sessionId: "ses_1",
    kind: "tool",
    name: "read_file",
    toolCallId: "tc_1",
    startedAt: "2026-12-15T10:00:02.000Z",
    endedAt: "2026-12-15T10:00:02.300Z",
    durationMs: 300,
    status: "ok",
    receivedAt: "2026-12-15T10:00:03.000Z",
    ...overrides,
  };
}

describe("mergeToolEvents", () => {
  it("puts the app's times and its word on errors on the matching step", () => {
    const { steps, events } = mergeToolEvents([step()], [event()]);
    expect(steps[0]).toMatchObject({ durationMs: 300, timing: "exact", looksLikeError: false });
    expect(events).toEqual([]);
  });

  it("keeps a reported error and leaves unmatched reports as events", () => {
    const failed = event({ status: "error", error: "ENOENT" });
    const stray = event({ id: "evt_2", toolCallId: "tc_9" });
    const plan = event({ id: "evt_3", kind: "step", name: "plan" });
    delete (plan as { toolCallId?: string }).toolCallId;
    const { steps, events } = mergeToolEvents(
      [step({ looksLikeError: false })],
      [failed, stray, plan],
    );
    expect(steps[0]).toMatchObject({ looksLikeError: true, reportedError: "ENOENT" });
    expect(events.map((e) => e.id)).toEqual(["evt_2", "evt_3"]);
  });
});

describe("POST /v1/events", () => {
  let gateway: TestGateway;

  afterEach(async () => {
    await gateway.close();
  });

  async function oneToolTurn(client: OpenAI): Promise<string> {
    const messages: OpenAI.ChatCompletionMessageParam[] = [
      { role: "user", content: "What's in a.ts?" },
    ];
    const first = await client.chat.completions.create({ model: "gpt-test", messages });
    const message = first.choices[0]?.message;
    const toolCallId = message?.tool_calls?.[0]?.id ?? "";
    if (message) messages.push(message);
    messages.push({ role: "tool", tool_call_id: toolCallId, content: "export const a = 1;" });
    await client.chat.completions.create({ model: "gpt-test", messages });
    return toolCallId;
  }

  it("needs a project key and a valid body", async () => {
    gateway = await startGateway();
    const noKey = await request(gateway.app).post("/v1/events").send({});
    expect(noKey.status).toBe(401);

    const bad = await request(gateway.app)
      .post("/v1/events")
      .set("authorization", `Bearer ${gateway.key}`)
      .send({
        session: "s1",
        events: [
          {
            name: "plan",
            startedAt: "2026-12-15T10:00:02.000Z",
            endedAt: "2026-12-15T10:00:01.000Z",
          },
        ],
      });
    expect(bad.status).toBe(400);
    expect(bad.body.error.message).toContain("endedAt");
  });

  it("merges tool timings into the session and shows the app's own steps", async () => {
    gateway = await startGateway({
      script: [
        { kind: "tool_calls", calls: [{ name: "read_file", arguments: '{"path":"a.ts"}' }] },
        { kind: "text", text: "It exports a." },
      ],
    });
    const toolCallId = await oneToolTurn(gateway.client({ "x-gateway-session": "evt-1" }));
    await gateway.recorder.idle();

    const sent = await request(gateway.app)
      .post("/v1/events")
      .set("authorization", `Bearer ${gateway.key}`)
      .send({
        session: "evt-1",
        events: [
          {
            name: "read_file",
            toolCallId,
            startedAt: new Date(Date.now() - 400).toISOString(),
            endedAt: new Date(Date.now() - 150).toISOString(),
            status: "error",
            error: "Permission denied",
          },
          {
            name: "plan next step",
            startedAt: new Date(Date.now() - 100).toISOString(),
            endedAt: new Date().toISOString(),
            attributes: { planner: "simple", steps: 2 },
          },
        ],
      });
    expect(sent.status).toBe(202);
    expect(sent.body.accepted).toBe(2);

    const res = await request(gateway.app).get(`/api/sessions/${sent.body.sessionId}`);
    expect(res.status).toBe(200);
    const detail = res.body as SessionDetail;
    expect(detail.toolSteps[0]).toMatchObject({
      toolCallId,
      timing: "exact",
      durationMs: 250,
      looksLikeError: true,
      reportedError: "Permission denied",
    });
    expect(detail.events).toHaveLength(1);
    expect(detail.events[0]).toMatchObject({
      kind: "step",
      name: "plan next step",
      attributes: { planner: "simple", steps: 2 },
    });
  });
});
