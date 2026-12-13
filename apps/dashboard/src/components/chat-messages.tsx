import type { NormalizedMessage } from "@llm-gateway/shared";
import { prettyJson } from "@/lib/format";
import { cn } from "@/lib/utils";

const ROLE_STYLE: Record<NormalizedMessage["role"], string> = {
  system: "border-line bg-canvas text-muted",
  user: "border-turn/30 bg-turn/[0.06]",
  assistant: "border-call/30 bg-call/[0.06]",
  tool: "border-tool/30 bg-tool/[0.06]",
};

/** Messages as a conversation: who said what, with tool calls and results inline. */
export function ChatMessages({
  messages,
  collapseBefore,
}: {
  messages: readonly NormalizedMessage[];
  /** Fold every message before this index, so a long history doesn't bury the new part. */
  collapseBefore?: number;
}) {
  if (messages.length === 0) return <p className="text-sm text-faint">No messages.</p>;
  const folded = collapseBefore ? messages.slice(0, collapseBefore) : [];
  const shown = collapseBefore ? messages.slice(collapseBefore) : messages;
  return (
    <div className="space-y-2">
      {folded.length > 0 ? (
        <details className="rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-muted">
          <summary className="cursor-pointer select-none">{folded.length} earlier messages</summary>
          <div className="mt-2 space-y-2">
            {folded.map((message, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a call's messages never reorder
              <Message key={`f${index}`} message={message} />
            ))}
          </div>
        </details>
      ) : null}
      {shown.map((message, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a call's messages never reorder
        <Message key={`m${index}`} message={message} />
      ))}
    </div>
  );
}

function Message({ message }: { message: NormalizedMessage }) {
  return (
    <div className={cn("rounded-lg border px-3 py-2", ROLE_STYLE[message.role])}>
      <div className="mb-1 flex items-center gap-2 text-[11px] font-medium uppercase tracking-wide text-faint">
        {message.role}
        {message.toolCallId ? (
          <span className="font-mono normal-case tracking-normal">for {message.toolCallId}</span>
        ) : null}
      </div>
      {message.text ? (
        <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-ink">
          {message.text}
        </p>
      ) : null}
      {message.toolCalls?.map((call) => (
        <div key={call.id} className="mt-2 rounded-md border border-tool/30 bg-canvas p-2">
          <p className="font-mono text-xs text-tool">
            {call.name} <span className="text-faint">{call.id}</span>
          </p>
          <pre className="mt-1 max-h-48 overflow-auto font-mono text-[11px] text-muted">
            {prettyJson(call.arguments)}
          </pre>
        </div>
      ))}
    </div>
  );
}
