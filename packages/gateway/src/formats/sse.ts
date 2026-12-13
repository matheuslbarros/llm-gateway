export interface SseEvent {
  readonly event?: string;
  readonly data: string;
}

/**
 * Splits a server-sent events byte stream into events. Chunks can end anywhere, even in the
 * middle of a line, so the parser keeps the unfinished tail until the next chunk arrives.
 */
export function createSseParser(): { push(chunk: string): SseEvent[]; flush(): SseEvent[] } {
  let buffer = "";

  function parseBlock(block: string): SseEvent | undefined {
    let event: string | undefined;
    const data: string[] = [];
    for (const rawLine of block.split("\n")) {
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      if (line.startsWith(":") || line === "") continue;
      const colon = line.indexOf(":");
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "event") event = value;
      else if (field === "data") data.push(value);
    }
    if (data.length === 0) return undefined;
    return event === undefined ? { data: data.join("\n") } : { event, data: data.join("\n") };
  }

  function drain(final: boolean): SseEvent[] {
    const normalized = buffer.replaceAll("\r\n", "\n");
    const blocks = normalized.split("\n\n");
    buffer = final ? "" : (blocks.pop() ?? "");
    const events: SseEvent[] = [];
    for (const block of blocks) {
      const event = parseBlock(block);
      if (event) events.push(event);
    }
    return events;
  }

  return {
    push(chunk) {
      buffer += chunk;
      return drain(false);
    },
    flush() {
      return drain(true);
    },
  };
}
