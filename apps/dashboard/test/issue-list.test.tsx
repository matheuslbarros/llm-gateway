import type { Issue } from "@llm-gateway/shared";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { IssueList } from "@/components/issue-list";

afterEach(cleanup);

const loop: Issue = {
  id: "ses_1:tool_loop:call_3",
  kind: "tool_loop",
  severity: "serious",
  projectId: "prj_1",
  sessionId: "ses_1",
  sessionTitle: "Why does the build fail?",
  turn: 2,
  callId: "call_3",
  at: "2026-12-14T10:00:00.000Z",
  message: "read_file ran 3 times with the same arguments in turn 2.",
};

const costly: Issue = {
  id: "ses_2:costly_session:0",
  kind: "costly_session",
  severity: "warning",
  projectId: "prj_1",
  sessionId: "ses_2",
  sessionTitle: "Write the release notes",
  at: "2026-12-14T09:00:00.000Z",
  message: "Cost $0.5000, 4.8 times the project's median session ($0.1050).",
};

describe("issue list", () => {
  it("names each issue, says how serious it is in words, and links to the call to open", () => {
    render(<IssueList issues={[loop, costly]} now={Date.parse("2026-12-14T10:05:00.000Z")} />);
    const rows = screen.getAllByRole("listitem").map((row) => row.textContent ?? "");
    expect(rows[0]).toContain("Serious");
    expect(rows[0]).toContain("Tool loop");
    expect(rows[0]).toContain("Why does the build fail?");
    expect(rows[0]).toContain("Turn 2");
    expect(rows[1]).toContain("Warning");
    expect(screen.getByRole("link", { name: "Open call" }).getAttribute("href")).toBe(
      "/sessions/ses_1?step=call_3",
    );
    expect(screen.getByRole("link", { name: "Open session" }).getAttribute("href")).toBe(
      "/sessions/ses_2",
    );
  });

  it("leaves the session title out inside a session", () => {
    render(<IssueList issues={[loop]} showSession={false} />);
    expect(screen.getByRole("listitem").textContent).not.toContain("Why does the build fail?");
  });
});
