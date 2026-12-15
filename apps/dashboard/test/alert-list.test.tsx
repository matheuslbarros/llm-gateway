import type { Alert } from "@llm-gateway/shared";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/app/actions", () => ({ markAlertReadAction: async () => {} }));

const { AlertList, alertHref } = await import("@/components/alert-list");

const base = { projectId: "proj_1", at: "2026-12-14T10:00:00.000Z" };
const alerts: Alert[] = [
  {
    ...base,
    id: "issue:1",
    kind: "serious_issue",
    issueKind: "tool_loop",
    sessionId: "ses_1",
    sessionTitle: "Fix the build",
    callId: "call_9",
    message: "read_file ran 4 times with the same arguments.",
  },
  {
    ...base,
    id: "proj_1:daily_cost:2026-12-14",
    kind: "daily_cost",
    message: "The project has spent $3.20 today (2026-12-14), above your $2.00 daily limit.",
    readAt: "2026-12-14T11:00:00.000Z",
  },
];

describe("alert list", () => {
  it("names what raised each alert and where to look", () => {
    render(
      <AlertList
        alerts={alerts}
        projectNames={new Map([["proj_1", "Demo agent"]])}
        now={Date.parse("2026-12-14T10:05:00.000Z")}
      />,
    );
    expect(screen.getByText("Daily cost")).toBeDefined();
    expect(screen.getByRole("link", { name: "Open call" }).getAttribute("href")).toBe(
      "/sessions/ses_1?step=call_9",
    );
    expect(screen.getAllByRole("button", { name: "Mark read" })).toHaveLength(1);
    expect(screen.getByTitle("Unread")).toBeDefined();
    expect(alertHref(alerts[1] as Alert)).toBe("/projects/proj_1/overview?days=1");
  });
});
