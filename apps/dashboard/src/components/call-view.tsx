"use client";

import type { CallDetail } from "@llm-gateway/shared";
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

/** One call: its numbers, the conversation it sent and got back, and the raw bodies. */
export function CallView({ call }: { call: CallDetail }) {
  const tone = callTone(call);
  const usage = call.usage;
  const input = call.body?.input ?? [];
  const facts: [string, string][] = [
    ["Model", call.model || call.requestedModel],
    ["API", `${call.api}${call.stream ? " · stream" : ""}`],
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
      <Tabs defaultValue="chat">
        <TabsList>
          <TabsTrigger value="chat">Chat</TabsTrigger>
          <TabsTrigger value="request">Request</TabsTrigger>
          <TabsTrigger value="response">Response</TabsTrigger>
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
      </Tabs>
    </div>
  );
}
