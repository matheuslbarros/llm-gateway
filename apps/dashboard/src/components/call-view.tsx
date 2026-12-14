"use client";

import type { CallAttempt, CallDetail } from "@llm-gateway/shared";
import { ChatMessages } from "@/components/chat-messages";
import { JsonBlock } from "@/components/json-block";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  formatCost,
  formatDateTime,
  formatDuration,
  formatPercent,
  formatTokens,
} from "@/lib/format";
import { callTone } from "@/lib/timeline";

const RECENT_MESSAGES = 4;

const API_NAMES: Record<string, string> = {
  "chat.completions": "Chat Completions",
  responses: "Responses",
  messages: "Anthropic Messages",
};

const OUTCOMES: Record<CallAttempt["outcome"], { label: string; tone: "good" | "warn" | "bad" }> = {
  ok: { label: "answered", tone: "good" },
  final_error: { label: "error", tone: "bad" },
  retryable_error: { label: "failed", tone: "warn" },
  timeout: { label: "timed out", tone: "warn" },
  skipped_open: { label: "skipped", tone: "warn" },
};

/** Every try the gateway made, in order, with the wait before the next one. */
function Attempts({ attempts }: { attempts: readonly CallAttempt[] }) {
  return (
    <section>
      <h3 className="mb-2 text-xs font-medium text-muted">Tries ({attempts.length})</h3>
      <ol className="space-y-1.5" aria-label="Tries">
        {attempts.map((attempt) => {
          const outcome = OUTCOMES[attempt.outcome];
          return (
            <li
              key={`${attempt.startedAt}-${attempt.provider}-${attempt.outcome}`}
              className="rounded-lg border border-line bg-raised/40 px-3 py-2 text-sm"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-[13px] text-ink">
                  {attempt.provider}/{attempt.model}
                </span>
                <Badge tone={outcome.tone}>
                  {outcome.label}
                  {attempt.httpStatus ? ` · ${attempt.httpStatus}` : ""}
                </Badge>
                <span className="ml-auto font-mono text-[11px] tabular-nums text-faint">
                  {formatDuration(attempt.latencyMs)}
                  {attempt.waitMs !== undefined
                    ? ` · waited ${formatDuration(attempt.waitMs)}`
                    : ""}
                </span>
              </div>
              {attempt.errorMessage ? (
                <p className="mt-1 text-[13px] text-muted">{attempt.errorMessage}</p>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** One call: its numbers, the conversation it sent and got back, and the raw bodies. */
export function CallView({ call }: { call: CallDetail }) {
  const tone = callTone(call);
  const usage = call.usage;
  const input = call.body?.input ?? [];
  const attempts = call.attempts ?? [];
  const upstream = call.body?.upstream;
  const facts: [string, string][] = [
    ["Model", call.model || call.requestedModel],
    ["Asked for", call.requestedModel || "–"],
    ["Provider", call.target ?? call.provider],
    ["Route", call.routeRule ?? "–"],
    ["API", `${API_NAMES[call.api] ?? call.api}${call.stream ? " · stream" : ""}`],
    ["Latency", formatDuration(call.latencyMs)],
    ["First token", formatDuration(call.ttftMs)],
    ["Input", usage ? `${formatTokens(usage.inputTokens)} tokens` : "–"],
    [
      "Cached",
      usage
        ? `${formatTokens(usage.cachedInputTokens)} (${formatPercent(usage.cachedInputTokens, usage.inputTokens)})`
        : "–",
    ],
    ["Output", usage ? `${formatTokens(usage.outputTokens)} tokens` : "–"],
    ["Reasoning", usage ? formatTokens(usage.reasoningTokens) : "–"],
    ["Cost", usage ? formatCost(call.costUsd) : "–"],
    ["Finish", call.finishReason ?? "–"],
    ["Started", formatDateTime(call.startedAt)],
    ["Turn · call", `${call.turn} · #${call.sequence}`],
  ];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="call">call #{call.sequence}</Badge>
        <Badge tone={tone === "error" ? "bad" : tone === "warning" ? "warn" : "good"}>
          {call.status} · {call.httpStatus}
        </Badge>
        <span className="font-mono text-[11px] text-faint">{call.id}</span>
      </div>
      {call.errorMessage ? (
        <p className="rounded-lg border border-bad/30 bg-bad/5 px-3 py-2 text-sm text-bad">
          {call.errorMessage}
        </p>
      ) : null}
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt className="text-[11px] uppercase tracking-wide text-faint">{label}</dt>
            <dd className="font-mono text-[13px] tabular-nums text-ink">{value}</dd>
          </div>
        ))}
      </dl>
      {attempts.length > 1 ? <Attempts attempts={attempts} /> : null}
      <Tabs defaultValue="chat">
        <TabsList>
          <TabsTrigger value="chat">Chat</TabsTrigger>
          <TabsTrigger value="request">Request</TabsTrigger>
          <TabsTrigger value="response">Response</TabsTrigger>
          {upstream ? <TabsTrigger value="upstream">Sent to provider</TabsTrigger> : null}
        </TabsList>
        <TabsContent value="chat" className="space-y-4">
          <section>
            <h3 className="mb-2 text-xs font-medium text-muted">Sent ({input.length} messages)</h3>
            <ChatMessages
              messages={input}
              collapseBefore={Math.max(0, input.length - RECENT_MESSAGES)}
            />
          </section>
          <section>
            <h3 className="mb-2 text-xs font-medium text-muted">Answer</h3>
            <ChatMessages messages={call.body?.output ?? []} />
          </section>
        </TabsContent>
        <TabsContent value="request">
          <JsonBlock value={call.body?.request ?? null} />
        </TabsContent>
        <TabsContent value="response">
          <JsonBlock value={call.body?.response ?? null} />
        </TabsContent>
        {upstream ? (
          <TabsContent value="upstream" className="space-y-4">
            <p className="text-sm text-muted">
              The gateway translated this call. These are the bodies in the provider&apos;s own
              format.
            </p>
            <section>
              <h3 className="mb-2 text-xs font-medium text-muted">Request</h3>
              <JsonBlock value={upstream.request ?? null} />
            </section>
            <section>
              <h3 className="mb-2 text-xs font-medium text-muted">Response</h3>
              <JsonBlock value={upstream.response ?? null} />
            </section>
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  );
}
