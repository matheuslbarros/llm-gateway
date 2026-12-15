import type { Page, ProjectSettings, SavedFilter, SessionSummary } from "@llm-gateway/shared";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { startGateway, type TestGateway } from "./helpers.ts";

describe("session search and saved filters", () => {
  let gateway: TestGateway;

  afterEach(async () => {
    await gateway.close();
  });

  async function seed(): Promise<void> {
    let asked = 0;
    gateway = await startGateway({
      reply: () => {
        asked += 1;
        return asked === 2
          ? { kind: "text", text: "The deploy timed out on step three." }
          : { kind: "text", text: "Done." };
      },
    });
    const ask = (session: string, content: string) =>
      gateway
        .client({ "x-gateway-session": session })
        .chat.completions.create({ model: "gpt-test", messages: [{ role: "user", content }] });
    await ask("release-notes", "Write the release notes");
    await ask("deploy-check", "Check the deploy");
    await ask("lunch", "Pick a place for lunch");
    await gateway.recorder.idle();
  }

  async function titles(query: string): Promise<string[]> {
    const res = await request(gateway.app).get(
      `/api/projects/${gateway.project.id}/sessions?${query}`,
    );
    expect(res.status).toBe(200);
    return (res.body as Page<SessionSummary>).items.map((s) => s.title).sort();
  }

  it("finds sessions by title, by key and by what was said in them", async () => {
    await seed();
    expect(await titles("q=release")).toEqual(["Write the release notes"]);
    expect(await titles("q=LUNCH")).toEqual(["Pick a place for lunch"]);
    expect(await titles("q=timed%20out")).toEqual(["Check the deploy"]);
    expect(await titles("q=a.*b")).toEqual([]);
    expect(await titles("model=gpt-test&errors=1")).toEqual([]);
    expect(await titles("minCost=0")).toHaveLength(3);
  });

  it("saves, lists and deletes named filters without touching other settings", async () => {
    await seed();
    const path = `/api/projects/${gateway.project.id}`;
    const saved = await request(gateway.app)
      .post(`${path}/filters`)
      .send({ name: "Deploys", query: "q=deploy" });
    expect(saved.status).toBe(201);
    const filter = saved.body as SavedFilter;

    await request(gateway.app)
      .put(`${path}/settings`)
      .send({
        thresholds: {
          toolLoopRepeats: 4,
          toolErrorStreak: 3,
          runawayTurnCalls: 25,
          retryStormTries: 5,
          contextShare: 0.8,
          costlySessionFactor: 3,
        },
        retentionDays: 14,
      })
      .expect(200);
    const settings = (await request(gateway.app).get(`${path}/settings`)).body as ProjectSettings;
    expect(settings.retentionDays).toBe(14);
    expect(settings.savedFilters).toEqual([filter]);

    await request(gateway.app).delete(`${path}/filters/${filter.id}`).expect(204);
    const after = (await request(gateway.app).get(`${path}/settings`)).body as ProjectSettings;
    expect(after.savedFilters).toEqual([]);
  });
});
