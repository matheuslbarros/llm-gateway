import type { AlertList, ProjectSettings } from "@llm-gateway/shared";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../src/services/issues.ts";
import { savePrice } from "../src/services/prices.ts";
import { startGateway, type TestGateway } from "./helpers.ts";

describe("alerts", () => {
  let gateway: TestGateway;

  afterEach(async () => {
    await gateway.close();
  });

  async function setAlerts(alerts: ProjectSettings["alerts"]): Promise<void> {
    const res = await request(gateway.app)
      .put(`/api/projects/${gateway.project.id}/settings`)
      .send({ ...DEFAULT_SETTINGS, alerts });
    expect(res.status).toBe(200);
  }

  async function list(query = ""): Promise<AlertList> {
    const res = await request(gateway.app).get(
      `/api/alerts?projectId=${gateway.project.id}${query}`,
    );
    expect(res.status).toBe(200);
    return res.body as AlertList;
  }

  it("raises cost alerts once, posts them to the webhook and marks them read", async () => {
    gateway = await startGateway();
    await savePrice(gateway.store, {
      model: "gpt-test",
      inputPerMillion: 1000,
      cachedInputPerMillion: 1000,
      cacheWritePerMillion: 1000,
      outputPerMillion: 1000,
      effectiveFrom: "2020-01-01T00:00:00.000Z",
    });
    await setAlerts({
      timeZone: "America/Sao_Paulo",
      seriousIssues: true,
      sessionCostUsd: 0.001,
      dailyCostUsd: 0.001,
      webhookUrl: "https://hooks.example.com/alerts",
    });
    const chat = gateway.client({ "x-gateway-session": "pricey" });
    for (let i = 0; i < 3; i += 1) {
      await chat.chat.completions.create({
        model: "gpt-test",
        messages: [{ role: "user", content: "Summarize the logs" }],
      });
    }
    await gateway.settled();

    const before = await list();
    expect(before.alerts.map((a) => a.kind).sort()).toEqual(["daily_cost", "session_cost"]);
    expect(before.unread).toBe(2);
    expect(gateway.webhookCalls).toHaveLength(2);
    expect(gateway.webhookCalls[0]?.url).toBe("https://hooks.example.com/alerts");
    expect(JSON.stringify(gateway.webhookCalls)).not.toContain("sk-");

    const session = before.alerts.find((a) => a.kind === "session_cost");
    await request(gateway.app)
      .post("/api/alerts/read")
      .send({ ids: [session?.id] })
      .expect(204);
    expect((await list("&unread=1")).alerts.map((a) => a.kind)).toEqual(["daily_cost"]);
    await request(gateway.app)
      .post("/api/alerts/read")
      .send({ projectId: gateway.project.id })
      .expect(204);
    expect((await list()).unread).toBe(0);
  });

  it("raises a serious issue as an alert and stays quiet when the rule is off", async () => {
    let asked = 0;
    gateway = await startGateway({
      reply: () => {
        asked += 1;
        return asked <= 3
          ? { kind: "tool_calls", calls: [{ name: "read_file", arguments: '{"path":"a.ts"}' }] }
          : { kind: "text", text: "Found it." };
      },
    });
    const chat = gateway.client({ "x-gateway-session": "loop" });
    const messages: Parameters<typeof chat.chat.completions.create>[0]["messages"] = [
      { role: "user", content: "Why does the build fail?" },
    ];
    for (let i = 0; i < 4; i += 1) {
      const completion = await chat.chat.completions.create({ model: "gpt-test", messages });
      const message = completion.choices[0]?.message;
      if (!message?.tool_calls?.length) break;
      messages.push(message);
      for (const toolCall of message.tool_calls) {
        messages.push({ role: "tool", tool_call_id: toolCall.id, content: "same contents" });
      }
    }
    await gateway.settled();
    const { alerts } = await list();
    expect(alerts.map((a) => [a.kind, a.issueKind])).toEqual([["serious_issue", "tool_loop"]]);
    expect(gateway.webhookCalls).toHaveLength(0);

    await setAlerts({ timeZone: "UTC", seriousIssues: false });
    await chat.chat.completions.create({ model: "gpt-test", messages });
    await gateway.settled();
    expect((await list()).alerts).toHaveLength(1);
  });

  it("refuses an unknown time zone and a webhook that isn't http", async () => {
    gateway = await startGateway();
    const path = `/api/projects/${gateway.project.id}/settings`;
    const bad = [
      { timeZone: "Mars/Olympus", seriousIssues: true },
      { timeZone: "UTC", seriousIssues: true, webhookUrl: "file:///etc/passwd" },
    ];
    for (const alerts of bad) {
      expect(
        (
          await request(gateway.app)
            .put(path)
            .send({ ...DEFAULT_SETTINGS, alerts })
        ).status,
      ).toBe(400);
    }
  });
});
