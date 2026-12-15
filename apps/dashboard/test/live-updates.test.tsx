import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

import { LiveUpdates } from "@/components/live-updates";

class FakeEventSource {
  static last: FakeEventSource | undefined;
  readonly url: string;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  private readonly listeners = new Map<string, () => void>();

  constructor(url: string) {
    this.url = url;
    FakeEventSource.last = this;
  }

  addEventListener(type: string, listener: () => void) {
    this.listeners.set(type, listener);
  }

  emit(type: string) {
    this.listeners.get(type)?.();
  }

  close() {
    this.closed = true;
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  refresh.mockClear();
  vi.stubGlobal("EventSource", FakeEventSource);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("LiveUpdates", () => {
  it("listens to its session and reloads once after a burst of events", () => {
    render(<LiveUpdates sessionId="ses_1" />);
    const source = FakeEventSource.last;
    expect(source?.url).toBe("/api/live?sessionId=ses_1");
    act(() => source?.onopen?.());
    expect(screen.getByRole("button").textContent).toContain("Live");

    act(() => {
      source?.emit("call.started");
      source?.emit("call.recorded");
      vi.advanceTimersByTime(1000);
    });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("shows a dropped stream and closes it when paused", () => {
    render(<LiveUpdates projectId="prj_1" />);
    const source = FakeEventSource.last;
    act(() => source?.onerror?.());
    expect(screen.getByRole("button").textContent).toContain("Reconnecting");
    act(() => screen.getByRole("button").click());
    expect(source?.closed).toBe(true);
    expect(screen.getByRole("button").textContent).toContain("Paused");
  });
});
