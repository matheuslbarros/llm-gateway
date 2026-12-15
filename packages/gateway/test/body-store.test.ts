import type { CallDetail } from "@llm-gateway/shared";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "../src/repos/memory.ts";
import { packBody, saveBody, unpackBody } from "../src/services/body-store.ts";
import { createProject } from "../src/services/projects.ts";
import { pruneOldSessions } from "../src/services/retention.ts";
import { startGateway, type TestGateway } from "./helpers.ts";

const LONG = "Read the build log and tell me which step failed. ".repeat(10);

describe("stored messages", () => {
  let gateway: TestGateway | undefined;

  afterEach(async () => {
    await gateway?.close();
    gateway = undefined;
  });

  it("stores a long message once and puts it back when a call is opened", async () => {
    gateway = await startGateway({ reply: () => ({ kind: "text", text: "Step three failed." }) });
    const chat = gateway.client({ "x-gateway-session": "build" });
    const first = [{ role: "user" as const, content: LONG }];
    await chat.chat.completions.create({ model: "gpt-test", messages: first });
    await chat.chat.completions.create({
      model: "gpt-test",
      messages: [
        ...first,
        { role: "assistant", content: "Step three failed." },
        { role: "user", content: "Why?" },
      ],
    });
    await gateway.recorder.idle();

    const calls = await gateway.store.calls.listBySessions(
      (await gateway.store.sessions.listByProject(gateway.project.id, { limit: 10 })).map(
        (s) => s.id,
      ),
    );
    expect(calls).toHaveLength(2);
    const second = calls[1];
    const raw = await gateway.store.bodies.findByCallId(second?.id ?? "");
    expect(JSON.stringify(raw)).not.toContain("Read the build log");

    const res = await request(gateway.app).get(`/api/calls/${second?.id}`);
    expect(res.status).toBe(200);
    const detail = res.body as CallDetail;
    const messages =
      (detail.body?.request as { messages: { content: string }[] } | undefined)?.messages ?? [];
    expect(messages.map((m) => m.content)).toEqual([LONG, "Step three failed.", "Why?"]);
  });

  it("keeps short messages inline and marks a message that is gone", async () => {
    const store = createMemoryStore();
    const body = {
      callId: "call_1",
      request: {
        messages: [
          { role: "user", content: "Hi" },
          { role: "user", content: LONG },
        ],
      },
      response: null,
      input: [],
      output: [],
    };
    const packed = packBody("proj_1", body, "2026-12-14T00:00:00.000Z");
    expect(packed.messages).toHaveLength(1);
    expect(packBody("proj_2", body, "2026-12-14T00:00:00.000Z").messages[0]?.id).not.toBe(
      packed.messages[0]?.id,
    );

    await store.bodies.insert(packed.body);
    const unpacked = await unpackBody(store, packed.body);
    expect((unpacked.request as { messages: unknown[] }).messages[1]).toEqual({
      missing: "This message was deleted.",
    });
  });

  it("deletes stored messages only when no kept session can use them", async () => {
    const store = createMemoryStore();
    const body = (callId: string) => ({
      callId,
      request: { messages: [{ role: "user", content: LONG }] },
      response: null,
      input: [],
      output: [],
    });
    const { project } = await createProject(store, "P");
    async function session(id: string, firstAt: string, lastAt: string): Promise<void> {
      for (const at of [firstAt, lastAt]) {
        await store.sessions.applyCall({
          sessionId: id,
          projectId: project.id,
          key: id,
          source: "header",
          title: id,
          at,
          turn: 1,
          model: "m",
          inputTokens: 1,
          cachedInputTokens: 0,
          outputTokens: 1,
          costUsd: 0,
          unpriced: false,
          isError: false,
          newToolSteps: 0,
        });
      }
    }
    await session("old", "2026-12-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z");
    await session("long", "2026-12-02T00:00:00.000Z", "2027-01-10T00:00:00.000Z");
    await saveBody(store, project.id, body("c1"), "2026-12-02T00:00:00.000Z");
    const id = packBody(project.id, body("c1"), "x").messages[0]?.id ?? "";

    await pruneOldSessions(store, new Date("2027-01-20T00:00:00.000Z"));
    expect((await store.messages.findMany([id])).size).toBe(1);

    await store.sessions.deleteMany(["long"]);
    await pruneOldSessions(store, new Date("2027-01-20T00:00:00.000Z"));
    expect((await store.messages.findMany([id])).size).toBe(0);
  });
});
