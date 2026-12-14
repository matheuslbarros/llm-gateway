import type { CallAttempt } from "@llm-gateway/shared";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CallView } from "@/components/call-view";
import { callTone, retryLabel } from "@/lib/timeline";
import { call } from "./fixtures";

const tries: CallAttempt[] = [
  {
    provider: "openai",
    model: "gpt-5",
    startedAt: "2026-12-12T10:00:00.000Z",
    latencyMs: 120,
    outcome: "retryable_error",
    httpStatus: 503,
    errorMessage: "Overloaded",
    waitMs: 400,
  },
  {
    provider: "anthropic",
    model: "claude-opus-5-5",
    startedAt: "2026-12-12T10:00:00.600Z",
    latencyMs: 900,
    outcome: "ok",
    httpStatus: 200,
  },
];

const fellBack = call({
  id: "call_f",
  sequence: 1,
  api: "chat.completions",
  provider: "anthropic",
  target: "anthropic/claude-opus-5-5",
  routeRule: "alias:smart",
  requestedModel: "smart",
  model: "claude-opus-5-5",
  attempts: tries,
});

describe("retries in the dashboard", () => {
  it("labels calls that needed more than one try", () => {
    expect(retryLabel(fellBack)).toBe("fell back");
    const retried = call({
      id: "call_r",
      sequence: 1,
      attempts: tries.map((t) => ({ ...t, provider: "openai" })),
    });
    expect(retryLabel(retried)).toBe("2 tries");
    expect(retryLabel(call({ id: "call_o", sequence: 1 }))).toBeUndefined();
  });

  it("treats Anthropic's normal stop reasons as normal", () => {
    expect(callTone(call({ id: "c", sequence: 1, finishReason: "end_turn" }))).toBe("ok");
    expect(callTone(call({ id: "c", sequence: 1, finishReason: "max_tokens" }))).toBe("warning");
  });

  it("lists each try with its outcome and wait", () => {
    render(
      <CallView
        call={{
          ...fellBack,
          body: {
            callId: "call_f",
            request: {},
            response: {},
            input: [],
            output: [],
            upstream: { request: { model: "claude-opus-5-5" }, response: {} },
          },
        }}
      />,
    );
    const items = within(screen.getByRole("list", { name: "Tries" })).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain("openai/gpt-5");
    expect(items[0]?.textContent).toContain("failed · 503");
    expect(items[0]?.textContent).toContain("Overloaded");
    expect(items[1]?.textContent).toContain("answered · 200");
    expect(screen.getAllByText("anthropic/claude-opus-5-5").length).toBeGreaterThan(0);
    expect(screen.getByText("alias:smart")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Sent to provider" })).toBeTruthy();
  });
});
