import { randomBytes } from "node:crypto";
import type { LiveEvent } from "@llm-gateway/shared";

export type LiveEventInput = Omit<LiveEvent, "id">;

/**
 * Recent call events kept in memory for the dashboard's live stream. A client that reconnects
 * sends the last id it saw and gets what it missed, as long as that is still in the buffer.
 */
export function createLiveFeed(capacity = 1000) {
  const boot = randomBytes(4).toString("hex");
  const buffer: LiveEvent[] = [];
  const listeners = new Set<(event: LiveEvent) => void>();
  let count = 0;

  function publish(input: LiveEventInput): LiveEvent {
    count += 1;
    const event: LiveEvent = { id: `${boot}:${count}`, ...input };
    buffer.push(event);
    if (buffer.length > capacity) buffer.shift();
    for (const listener of listeners) listener(event);
    return event;
  }

  /**
   * The events after `lastId`. Undefined when they can't all be given: the id is from an
   * earlier run of the gateway, or older than the buffer. The client should reload then.
   */
  function since(lastId: string): LiveEvent[] | undefined {
    const [idBoot, raw] = lastId.split(":");
    const seen = Number(raw);
    if (idBoot !== boot || !Number.isInteger(seen) || seen > count) return undefined;
    const oldest = count - buffer.length + 1;
    if (seen < oldest - 1) return undefined;
    return buffer.slice(seen - oldest + 1);
  }

  function subscribe(listener: (event: LiveEvent) => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return { publish, since, subscribe };
}

export type LiveFeed = ReturnType<typeof createLiveFeed>;
