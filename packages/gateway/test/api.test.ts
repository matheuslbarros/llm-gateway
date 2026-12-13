import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { startGateway, type TestGateway } from "./helpers.ts";

let gateway: TestGateway | undefined;
afterEach(async () => {
  await gateway?.close();
  gateway = undefined;
});

describe("read API", () => {
  it("creates a project whose key works once and is never listed", async () => {
    gateway = await startGateway();
    const created = await request(gateway.app).post("/api/projects").send({ name: "Harness" });
    expect(created.status).toBe(201);
    const key: string = created.body.key;
    expect(key.startsWith("gw_")).toBe(true);
    const list = await request(gateway.app).get("/api/projects");
    expect(list.body.map((p: { name: string }) => p.name)).toContain("Harness");
    expect(JSON.stringify(list.body)).not.toContain(key);
    expect(JSON.stringify(list.body)).not.toContain("keyHash");
    const call = await request(gateway.app)
      .post("/v1/responses")
      .set("authorization", `Bearer ${key}`)
      .send({ model: "m", input: "hi" });
    expect(call.status).toBe(200);
  });

  it("checks inputs", async () => {
    gateway = await startGateway();
    const res = await request(gateway.app).post("/api/projects").send({ name: "" });
    expect(res.status).toBe(400);
    const missing = await request(gateway.app).get("/api/sessions/nope");
    expect(missing.status).toBe(404);
  });

  it("needs the admin token when one is set", async () => {
    gateway = await startGateway({ adminToken: "a-long-admin-token-123" });
    expect((await request(gateway.app).get("/api/projects")).status).toBe(401);
    const ok = await request(gateway.app)
      .get("/api/projects")
      .set("authorization", "Bearer a-long-admin-token-123");
    expect(ok.status).toBe(200);
  });

  it("lists sessions newest first, in pages", async () => {
    gateway = await startGateway();
    for (const name of ["a", "b", "c"]) {
      await gateway
        .client({ "x-gateway-session": name })
        .responses.create({ model: "m", input: name });
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await gateway.recorder.idle();
    const first = await request(gateway.app).get(
      `/api/projects/${gateway.project.id}/sessions?limit=2`,
    );
    expect(first.body.items.map((s: { title: string }) => s.title)).toEqual(["c", "b"]);
    expect(first.body.items[0].key).toBeUndefined();
    const second = await request(gateway.app).get(
      `/api/projects/${gateway.project.id}/sessions?limit=2&before=${encodeURIComponent(first.body.nextCursor)}`,
    );
    expect(second.body.items.map((s: { title: string }) => s.title)).toEqual(["a"]);
    expect(second.body.nextCursor).toBeUndefined();
  });

  it("returns a call with its bodies", async () => {
    gateway = await startGateway();
    await gateway.client().responses.create({ model: "m", input: "show me" });
    await gateway.recorder.idle();
    const [session] = await gateway.store.sessions.listByProject(gateway.project.id, { limit: 1 });
    const [call] = await gateway.store.calls.listBySession(session?.id ?? "");
    const res = await request(gateway.app).get(`/api/calls/${call?.id}`);
    expect(res.body.body.request).toMatchObject({ model: "m", input: "show me" });
    expect(res.body.body.output[0]).toMatchObject({ role: "assistant" });
  });
});

describe("prices and cost", () => {
  it("prices new calls, and fills in calls made before the price existed", async () => {
    gateway = await startGateway({
      script: [
        {
          kind: "text",
          text: "a",
          usage: { inputTokens: 1_000_000, cachedTokens: 0, outputTokens: 0 },
        },
        {
          kind: "text",
          text: "b",
          usage: { inputTokens: 1_000_000, cachedTokens: 500_000, outputTokens: 1_000_000 },
        },
      ],
    });
    const client = gateway.client({ "x-gateway-session": "priced" });
    await client.responses.create({ model: "gpt-x-2026-01-01", input: "before price" });
    await gateway.recorder.idle();
    let [session] = await gateway.store.sessions.listByProject(gateway.project.id, { limit: 1 });
    expect(session).toMatchObject({ costUsd: 0, unpricedCallCount: 1 });

    const put = await request(gateway.app).put("/api/prices").send({
      model: "gpt-x",
      inputPerMillion: 2,
      cachedInputPerMillion: 0.5,
      outputPerMillion: 8,
    });
    expect(put.body.pricedCalls).toBe(1);

    await client.responses.create({ model: "gpt-x-2026-01-01", input: "after price" });
    await gateway.recorder.idle();
    [session] = await gateway.store.sessions.listByProject(gateway.project.id, { limit: 1 });
    const calls = await gateway.store.calls.listBySession(session?.id ?? "");
    expect(calls.map((c) => c.costUsd)).toEqual([2, 0.5 * 2 + 0.5 * 0.5 + 8]);
    expect(session?.costUsd).toBeCloseTo(2 + 9.25);
    expect(session?.unpricedCallCount).toBe(0);
    const prices = await request(gateway.app).get("/api/prices");
    expect(prices.body[0]).toMatchObject({ model: "gpt-x", cacheWritePerMillion: 2 });
  });
});
