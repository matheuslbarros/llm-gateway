"use client";

import type { ProjectSettings } from "@llm-gateway/shared";
import { useActionState } from "react";
import { saveSettingsAction } from "@/app/actions";
import { Button } from "@/components/ui/button";

const inputClass =
  "h-9 w-28 rounded-md border border-line bg-canvas px-3 text-right font-mono text-sm text-ink focus:border-call/60 focus:outline-none";

interface Field {
  readonly name: string;
  readonly label: string;
  readonly help: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly unit?: string;
}

export function SettingsForm({
  projectId,
  settings,
}: {
  projectId: string;
  settings: ProjectSettings;
}) {
  const [state, action, pending] = useActionState(
    saveSettingsAction.bind(null, projectId),
    undefined,
  );
  const t = settings.thresholds;
  const fields: Field[] = [
    {
      name: "toolLoopRepeats",
      label: "Tool loop",
      help: "Same tool, same arguments, this many times in one turn.",
      value: t.toolLoopRepeats,
      min: 2,
      max: 100,
      unit: "times",
    },
    {
      name: "toolErrorStreak",
      label: "Tool errors in a row",
      help: "This many tool results in a row that look like errors.",
      value: t.toolErrorStreak,
      min: 2,
      max: 100,
      unit: "results",
    },
    {
      name: "runawayTurnCalls",
      label: "Runaway turn",
      help: "More model calls than this for one user message.",
      value: t.runawayTurnCalls,
      min: 2,
      max: 1000,
      unit: "calls",
    },
    {
      name: "retryStormTries",
      label: "Retry storm",
      help: "This many failed tries (429, 5xx, timeouts) in one session.",
      value: t.retryStormTries,
      min: 1,
      max: 1000,
      unit: "tries",
    },
    {
      name: "contextPercent",
      label: "Context near limit",
      help: "Input above this share of the context window you set on the Prices page.",
      value: Math.round(t.contextShare * 100),
      min: 1,
      max: 100,
      unit: "%",
    },
    {
      name: "costlySessionFactor",
      label: "Costly session",
      help: "A session costing this many times the median session in the range.",
      value: t.costlySessionFactor,
      min: 1.1,
      max: 100,
      step: 0.1,
      unit: "× median",
    },
    {
      name: "retentionDays",
      label: "Keep data for",
      help: "Sessions whose last call is older are deleted, with every call and body.",
      value: settings.retentionDays,
      min: 1,
      max: 3650,
      unit: "days",
    },
  ];
  return (
    <form action={action} className="space-y-4">
      <div className="divide-y divide-line/70">
        {fields.map((field) => (
          <label
            key={field.name}
            className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 py-3"
          >
            <span className="min-w-0">
              <span className="block text-sm font-medium text-ink">{field.label}</span>
              <span className="block text-xs text-muted">{field.help}</span>
            </span>
            <span className="flex items-center gap-2 text-xs text-muted">
              <input
                name={field.name}
                type="number"
                required
                defaultValue={field.value}
                min={field.min}
                max={field.max}
                step={field.step ?? 1}
                className={inputClass}
              />
              <span className="w-16">{field.unit}</span>
            </span>
          </label>
        ))}
      </div>
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save settings"}
        </Button>
        {state && !state.ok ? <p className="text-sm text-bad">{state.message}</p> : null}
        {state?.ok ? (
          <p className="text-sm text-good">Saved. Issues use the new limits now.</p>
        ) : null}
      </div>
    </form>
  );
}
