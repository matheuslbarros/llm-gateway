import { createHash } from "node:crypto";
import type { CallBody } from "@llm-gateway/shared";
import type { MessageRecord, Store } from "../repos/types.ts";

/** Messages shorter than this stay inline: a reference would save next to nothing. */
const MIN_SHARED_BYTES = 200;

/** Where a body keeps the conversation, which agents resend in full on every call. */
type Path = readonly string[];
const MESSAGE_ARRAYS: readonly Path[] = [
  ["request", "messages"],
  ["request", "input"],
  ["input"],
  ["upstream", "request", "messages"],
  ["upstream", "request", "input"],
];

/** MongoDB keeps keys that start with "$" for itself, so the reference key doesn't. */
const REF_KEY = "__msg";

interface MessageRef {
  readonly [REF_KEY]: string;
}

function isRef(value: unknown): value is MessageRef {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.keys(value).length === 1 &&
    typeof (value as Record<string, unknown>)[REF_KEY] === "string"
  );
}

function messageId(projectId: string, json: string): string {
  return `msg_${createHash("sha256").update(`${projectId}\u0000${json}`).digest("hex").slice(0, 32)}`;
}

/** Copies `body` with the array at `path` passed through `map`, when there is one. */
function mapArrayAt(body: unknown, path: Path, map: (items: unknown[]) => unknown[]): unknown {
  if (typeof body !== "object" || body === null) return body;
  const [head, ...rest] = path;
  if (head === undefined) return Array.isArray(body) ? map(body) : body;
  const record = body as Record<string, unknown>;
  if (!(head in record)) return body;
  return { ...record, [head]: mapArrayAt(record[head], rest, map) };
}

/**
 * Splits the conversation out of a call's body: each longer message is stored once per
 * project and the body keeps a reference. An agent resends its whole history on every call,
 * so a long session otherwise stores the same messages again and again.
 */
export function packBody(
  projectId: string,
  body: CallBody,
  usedAt: string,
): { body: CallBody; messages: MessageRecord[] } {
  const messages = new Map<string, MessageRecord>();
  let packed: unknown = body;
  for (const path of MESSAGE_ARRAYS) {
    packed = mapArrayAt(packed, path, (items) =>
      items.map((item) => {
        const json = JSON.stringify(item);
        if (json === undefined || json.length < MIN_SHARED_BYTES) return item;
        const id = messageId(projectId, json);
        messages.set(id, { id, projectId, content: item, lastUsedAt: usedAt });
        return { [REF_KEY]: id } satisfies MessageRef;
      }),
    );
  }
  return { body: packed as CallBody, messages: [...messages.values()] };
}

/** Puts the stored messages back into a packed body. Bodies stored whole pass through. */
export async function unpackBody(store: Store, body: CallBody): Promise<CallBody> {
  const ids = new Set<string>();
  for (const path of MESSAGE_ARRAYS) {
    mapArrayAt(body, path, (items) => {
      for (const item of items) if (isRef(item)) ids.add(item[REF_KEY]);
      return items;
    });
  }
  if (ids.size === 0) return body;
  const found = await store.messages.findMany([...ids]);
  let unpacked: unknown = body;
  for (const path of MESSAGE_ARRAYS) {
    unpacked = mapArrayAt(unpacked, path, (items) =>
      items.map((item) =>
        isRef(item) ? (found.get(item[REF_KEY]) ?? { missing: "This message was deleted." }) : item,
      ),
    );
  }
  return unpacked as CallBody;
}

/** Stores a call's body with its conversation split out. */
export async function saveBody(store: Store, projectId: string, body: CallBody, usedAt: string) {
  const packed = packBody(projectId, body, usedAt);
  await store.messages.upsertMany(packed.messages);
  await store.bodies.insert(packed.body);
}
