import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { startGateway, type TestGateway } from "./helpers.ts";

let gateway: TestGateway | undefined;
afterEach(async () => {
  await gateway?.close();
  gateway = undefined;
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("sessions, turns and tool steps", () => {
  it("groups calls by the session header", async () => {
    gateway = await startGateway();
    const a = gateway.client({ "x-gateway-session": "chat-1" });
    const b = gateway.client({ "x-gateway-session": "chat-2" });
    await a.responses.create({ model: "m", input: "first" });
    await a.responses.create({ model: "m", input: "second" });
    await b.responses.create({ model: "m", input: "first" });
    await gateway.recorder.idle();
    const sessions = await gateway.store.sessions.listByProject(gateway.project.id, { limit: 10 });
    expect(sessions.map((s) => [s.key, s.source, s.callCount]).sort()).toEqual([
      ["chat-1", "header", 2],
      ["chat-2", "header", 1],
    ]);
  });

  it("infers one session from the start of a growing conversation", async () => {
    gateway = await startGateway();
    const client = gateway.client();
    const start = [
      { role: "system" as const, content: "sys" },
      { role: "user" as const, content: "plan a trip" },
    ];
    await client.chat.completions.create({ model: "m", messages: start });
    await client.chat.completions.create({
      model: "m",
      messages: [...start, { role: "assistant", content: "ok" }, { role: "user", content: "and?" }],
    });
    await client.chat.completions.create({
      model: "m",
      messages: [{ role: "user", content: "other" }],
    });
    await gateway.recorder.idle();
    const sessions = await gateway.store.sessions.listByProject(gateway.project.id, { limit: 10 });
    const counts = sessions.map((s) => [s.title, s.callCount, s.turnCount]).sort();
    expect(counts).toEqual([
      ["other", 1, 1],
      ["plan a trip", 2, 2],
    ]);
  });

  it("follows an agent loop: turns, sequence and tool steps with their results", async () => {
    gateway = await startGateway({
      script: [
        {
          kind: "tool_calls",
          calls: [
            { name: "read_file", arguments: '{"path":"README.md"}' },
            { name: "ls", arguments: '{"path":"."}' },
          ],
        },
        { kind: "text", text: "The README says hello." },
        { kind: "text", text: "Bye." },
      ],
    });
    const client = gateway.client({ "x-gateway-session": "agent-run" });
    const history: unknown[] = [{ role: "user", content: "What does the README say?" }];
    const first = await client.responses.create({ model: "m", input: history as never });
    const calls = first.output.filter((item) => item.type === "function_call");
    expect(calls).toHaveLength(2);
    history.push(...first.output);
    await sleep(15);
    history.push(
      { type: "function_call_output", call_id: calls[0]?.call_id, output: "hello" },
      {
        type: "function_call_output",
        call_id: calls[1]?.call_id,
        output: "Error: permission denied",
      },
    );
    const second = await client.responses.create({ model: "m", input: history as never });
    history.push(...second.output, { role: "user", content: "Thanks" });
    await client.responses.create({ model: "m", input: history as never });
    await gateway.recorder.idle();

    const res = await request(gateway.app).get(
      `/api/sessions/${(await gateway.store.sessions.listByProject(gateway.project.id, { limit: 1 }))[0]?.id}`,
    );
    expect(res.status).toBe(200);
    const { session, calls: recorded, toolSteps } = res.body;
    expect(session).toMatchObject({ callCount: 3, turnCount: 2, toolStepCount: 2 });
    expect(recorded.map((c: { turn: number; sequence: number }) => [c.turn, c.sequence])).toEqual([
      [1, 1],
      [1, 2],
      [2, 3],
    ]);
    expect(recorded[0].finishReason).toBe("tool_calls");
    expect(toolSteps).toHaveLength(2);
    const [read, list] = toolSteps;
    expect(read).toMatchObject({
      name: "read_file",
      arguments: '{"path":"README.md"}',
      result: "hello",
      looksLikeError: false,
      requestedByCallId: recorded[0].id,
      resolvedByCallId: recorded[1].id,
      turn: 1,
    });
    expect(read.durationMs).toBeGreaterThanOrEqual(10);
    expect(list).toMatchObject({ name: "ls", looksLikeError: true });
  });

  it("closes a tool step from Chat Completions tool messages too", async () => {
    gateway = await startGateway({
      script: [{ kind: "tool_calls", calls: [{ name: "search", arguments: '{"q":"x"}' }] }],
    });
    const client = gateway.client();
    const messages: never[] = [{ role: "user", content: "find x" }] as never[];
    const first = await client.chat.completions.create({ model: "m", messages });
    const toolCall = first.choices[0]?.message.tool_calls?.[0];
    await client.chat.completions.create({
      model: "m",
      messages: [
        ...messages,
        first.choices[0]?.message as never,
        { role: "tool", tool_call_id: toolCall?.id ?? "", content: "found x" },
      ],
    });
    await gateway.recorder.idle();
    const [session] = await gateway.store.sessions.listByProject(gateway.project.id, { limit: 1 });
    const steps = await gateway.store.toolSteps.listBySession(session?.id ?? "");
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ name: "search", result: "found x" });
    expect(session?.turnCount).toBe(1);
  });

  it("keeps a retry after a failed call in the same turn", async () => {
    gateway = await startGateway({
      script: [
        { kind: "error", status: 500, message: "Upstream hiccup" },
        { kind: "text", text: "Done" },
        { kind: "text", text: "Again" },
      ],
      // The client retries here, not the gateway.
      reliability: { retryMax: 0 },
    });
    const g = gateway;
    const raw = { model: "m", messages: [{ role: "user", content: "hi" }] };
    const send = () =>
      request(g.app)
        .post("/v1/chat/completions")
        .set("authorization", `Bearer ${g.key}`)
        .set("x-gateway-session", "retry")
        .send(raw);
    expect((await send()).status).toBe(500);
    expect((await send()).status).toBe(200);
    expect((await send()).status).toBe(200);
    await gateway.recorder.idle();
    const [session] = await gateway.store.sessions.listByProject(gateway.project.id, { limit: 1 });
    const calls = await gateway.store.calls.listBySession(session?.id ?? "");
    expect(calls.map((c) => c.turn)).toEqual([1, 1, 2]);
  });

  it("marks a streamed answer that hit the token limit as cut off", async () => {
    gateway = await startGateway({ script: [{ kind: "text", text: "Half an ans", cutOff: true }] });
    const stream = gateway.client().responses.stream({ model: "m", input: "long please" });
    await stream.finalResponse().catch(() => undefined);
    await gateway.recorder.idle();
    const [session] = await gateway.store.sessions.listByProject(gateway.project.id, { limit: 1 });
    const [call] = await gateway.store.calls.listBySession(session?.id ?? "");
    expect(call).toMatchObject({ status: "ok", finishReason: "length", outputText: "Half an ans" });
  });
});
