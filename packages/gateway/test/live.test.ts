import type { LiveEvent } from "@llm-gateway/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createLiveFeed } from "../src/services/live.ts";
import { startGateway, type TestGateway } from "./helpers.ts";

function sample(n: number) {
  return {
    type: "call.recorded",
    projectId: "prj_1",
    sessionId: "ses_1",
    itemId: `call_${n}`,
    at: "2026-12-15T10:00:00.000Z",
  } as const;
}

describe("live feed", () => {
  it("gives the events after an id and tells a gap from nothing new", () => {
    const feed = createLiveFeed(3);
    const first = feed.publish(sample(1));
    feed.publish(sample(2));
    const third = feed.publish(sample(3));
    expect(feed.since(first.id)?.map((e) => e.itemId)).toEqual(["call_2", "call_3"]);
    expect(feed.since(third.id)).toEqual([]);

    feed.publish(sample(4));
    feed.publish(sample(5));
    expect(feed.since(first.id)).toBeUndefined();
    expect(feed.since(third.id)?.map((e) => e.itemId)).toEqual(["call_4", "call_5"]);
  });

  it("refuses ids from another run of the gateway", () => {
    const old = createLiveFeed().publish(sample(1));
    const feed = createLiveFeed();
    feed.publish(sample(1));
    expect(feed.since(old.id)).toBeUndefined();
    expect(feed.since("nonsense")).toBeUndefined();
  });

  it("stops calling a listener once it unsubscribes", () => {
    const feed = createLiveFeed();
    const seen: string[] = [];
    const stop = feed.subscribe((event) => seen.push(event.itemId));
    feed.publish(sample(1));
    stop();
    feed.publish(sample(2));
    expect(seen).toEqual(["call_1"]);
  });
});

interface Frame {
  readonly id?: string;
  readonly event?: string;
  readonly data?: string;
}

/** Reads server-sent event frames until `count` named events arrive. */
async function readFrames(response: Response, count: number): Promise<Frame[]> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("no body");
  const decoder = new TextDecoder();
  const frames: Frame[] = [];
  let buffer = "";
  while (frames.length < count) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let end = buffer.indexOf("\n\n");
    while (end >= 0) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const frame: Record<string, string> = {};
      for (const line of block.split("\n")) {
        const colon = line.indexOf(":");
        if (colon > 0) frame[line.slice(0, colon)] = line.slice(colon + 1).trim();
      }
      if (frame.event) frames.push(frame);
      end = buffer.indexOf("\n\n");
    }
  }
  await reader.cancel();
  return frames;
}

describe("GET /api/live", () => {
  let gateway: TestGateway;

  afterEach(async () => {
    await gateway.close();
  });

  it("streams a start and a record for each call, filtered to the session asked for", async () => {
    gateway = await startGateway();
    const ask = (session: string, content: string) =>
      gateway
        .client({ "x-gateway-session": session })
        .chat.completions.create({ model: "gpt-test", messages: [{ role: "user", content }] })
        .withResponse();
    const { response: firstAnswer } = await ask("live-1", "Hello");
    const sessionId = firstAnswer.headers.get("x-gateway-session-id") ?? "";
    await gateway.recorder.idle();

    const controller = new AbortController();
    const response = await fetch(`${gateway.url}/api/live?sessionId=${sessionId}`, {
      signal: controller.signal,
    });
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const framesPromise = readFrames(response, 2);
    await ask("other", "Hi");
    await ask("live-1", "Again");
    await gateway.recorder.idle();

    const frames = await framesPromise;
    controller.abort();
    expect(frames.map((f) => f.event)).toEqual(["call.started", "call.recorded"]);
    const events = frames.map((f) => JSON.parse(f.data ?? "{}") as LiveEvent);
    expect(events.every((event) => event.sessionId === sessionId)).toBe(true);
    expect(events[0]?.itemId).toBe(events[1]?.itemId);
    expect(frames[1]?.id).toBe(events[1]?.id);
  });

  it("replays what was missed after Last-Event-ID, and says reset when it can't", async () => {
    gateway = await startGateway();
    const ask = (content: string) =>
      gateway
        .client()
        .chat.completions.create({ model: "gpt-test", messages: [{ role: "user", content }] });
    const first = await fetch(`${gateway.url}/api/live`);
    const firstFrames = readFrames(first, 2);
    await ask("One");
    await gateway.recorder.idle();
    const [started] = await firstFrames;
    expect(started?.event).toBe("call.started");

    const resumed = await fetch(`${gateway.url}/api/live`, {
      headers: { "last-event-id": started?.id ?? "" },
    });
    const [missed] = await readFrames(resumed, 1);
    expect(missed?.event).toBe("call.recorded");

    const lost = await fetch(`${gateway.url}/api/live?lastEventId=gone:1`);
    const [reset] = await readFrames(lost, 1);
    expect(reset?.event).toBe("reset");
  });
});
