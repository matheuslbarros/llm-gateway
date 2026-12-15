import type { IssueKind } from "@llm-gateway/shared";

/** What each kind is called on screen, and what it usually means. */
export const ISSUE_LABELS: Record<IssueKind, { label: string; meaning: string }> = {
  tool_loop: {
    label: "Tool loop",
    meaning: "The agent ran the same tool with the same arguments again and again.",
  },
  tool_error_streak: {
    label: "Tool errors in a row",
    meaning: "Tool results kept looking like errors, so the agent may be stuck.",
  },
  runaway_turn: {
    label: "Runaway turn",
    meaning: "One user message led to a very long chain of model calls.",
  },
  retry_storm: {
    label: "Retry storm",
    meaning: "Providers kept failing, so calls were retried many times.",
  },
  cut_off: {
    label: "Cut-off answer",
    meaning: "The answer stopped at the output token limit.",
  },
  context_near_limit: {
    label: "Context near limit",
    meaning: "The prompt is close to filling the model's context window.",
  },
  cache_drop: {
    label: "Cache drop",
    meaning: "The prompt cache stopped matching, so input cost went up.",
  },
  costly_session: {
    label: "Costly session",
    meaning: "The session cost much more than the project's usual session.",
  },
};
