import type { StepEvent } from "@llm-gateway/shared";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ChatMessages } from "@/components/chat-messages";
import { Timeline } from "@/components/timeline";
import { formatAgo, formatCost, formatDuration, formatTokens } from "@/lib/format";
import { buildTimeline, callTone } from "@/lib/timeline";
import { call, sampleSession } from "./fixtures";

describe("buildTimeline", () => {
  it("groups calls by turn and puts each call's tool steps under it", () => {
    const { rows, durationMs } = buildTimeline(sampleSession());
    expect(rows.map((row) => row.key)).toEqual([
      "turn-1",
      "call_a",
      "step_1",
      "step_2",
      "call_b",
      "turn-2",
      "call_c",
    ]);
    expect(durationMs).toBe(3000);
  });

  it("places bars on the session's clock", () => {
    const { rows } = buildTimeline(sampleSession());
    const callB = rows.find((row) => row.key === "call_b");
    expect(callB && "offset" in callB ? [callB.offset, callB.width] : []).toEqual([
      50,
      (500 / 3000) * 100,
    ]);
    const unresolved = rows.find((row) => row.key === "step_2");
    expect(unresolved && "width" in unresolved ? unresolved.width : 0).toBeGreaterThan(0);
  });

  it("puts the app's reported steps after the call they followed", () => {
    const session = sampleSession();
    const plan: StepEvent = {
      id: "evt_plan",
      projectId: "prj_1",
      sessionId: "ses_1",
      kind: "step",
      name: "plan",
      startedAt: session.calls[1]?.endedAt ?? "",
      endedAt: session.calls[2]?.startedAt ?? "",
      durationMs: 500,
      status: "ok",
      receivedAt: session.calls[2]?.startedAt ?? "",
    };
    const { rows } = buildTimeline({ ...session, events: [plan] });
    const keys = rows.map((row) => row.key);
    expect(keys.indexOf("evt_plan")).toBe(keys.indexOf("call_b") + 1);
    const view = render(<Timeline detail={{ ...session, events: [plan] }} basePath="/s" />);
    expect(view.getByText("plan")).toBeTruthy();
    view.unmount();
  });

  it("tells errors and cut-off answers apart", () => {
    expect(callTone(call({ id: "a", sequence: 1, status: "error" }))).toBe("error");
    expect(callTone(call({ id: "a", sequence: 1, finishReason: "length" }))).toBe("warning");
    expect(callTone(call({ id: "a", sequence: 1, finishReason: "tool_calls" }))).toBe("ok");
  });
});

describe("Timeline", () => {
  it("renders turns, calls and tool steps, and marks the selected row", () => {
    render(<Timeline detail={sampleSession()} basePath="/sessions/ses_1" selectedId="call_b" />);
    const list = screen.getByRole("list", { name: "Session timeline" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(7);
    expect(items[0]?.textContent).toContain("Turn 1");
    expect(items[0]?.textContent).toContain("Fix the test");
    expect(items[2]?.textContent).toContain("read_file");
    expect(items[3]?.textContent).toContain("no result yet");
    const selected = items[4]?.querySelector("a");
    expect(selected?.getAttribute("aria-current")).toBe("true");
    expect(selected?.getAttribute("href")).toBe("/sessions/ses_1?step=call_b");
    expect(items[6]?.textContent).toContain("429 error");
  });

  it("says so when a session has no calls", () => {
    const empty = { ...sampleSession(), calls: [], toolSteps: [] };
    render(<Timeline detail={empty} basePath="/x" />);
    expect(screen.getByText("This session has no calls yet.")).toBeTruthy();
  });
});

describe("ChatMessages", () => {
  it("folds earlier messages and shows tool calls with their arguments", () => {
    render(
      <ChatMessages
        collapseBefore={1}
        messages={[
          { role: "system", text: "Be brief." },
          {
            role: "assistant",
            text: "",
            toolCalls: [{ id: "c1", name: "ls", arguments: '{"path":"."}' }],
          },
          { role: "tool", text: "a.txt", toolCallId: "c1" },
        ]}
      />,
    );
    expect(screen.getByText("1 earlier messages")).toBeTruthy();
    expect(screen.getByText(/"path": "."/)).toBeTruthy();
    expect(screen.getByText("for c1")).toBeTruthy();
  });
});

describe("format", () => {
  it("formats costs, tokens, durations and ages", () => {
    expect(formatCost(undefined)).toBe("no price");
    expect(formatCost(0.00001)).toBe("<$0.0001");
    expect(formatCost(0.01234)).toBe("$0.0123");
    expect(formatCost(12.5)).toBe("$12.50");
    expect(formatTokens(950)).toBe("950");
    expect(formatTokens(1234)).toBe("1.2k");
    expect(formatTokens(2_500_000)).toBe("2.5M");
    expect(formatDuration(850)).toBe("850 ms");
    expect(formatDuration(2400)).toBe("2.40 s");
    expect(formatDuration(63_000)).toBe("1 min 3 s");
    expect(formatAgo("2026-01-01T00:00:00.000Z", Date.parse("2026-01-01T00:05:00.000Z"))).toBe(
      "5 min ago",
    );
  });
});
