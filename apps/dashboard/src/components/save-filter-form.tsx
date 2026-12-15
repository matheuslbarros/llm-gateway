"use client";

import { useActionState } from "react";
import { saveFilterAction } from "@/app/actions";

/** Saves the session list's current filters under a name the person picks. */
export function SaveFilterForm({
  projectId,
  query,
  suggestedName,
}: {
  projectId: string;
  query: string;
  suggestedName: string;
}) {
  const [state, action, pending] = useActionState(
    saveFilterAction.bind(null, projectId, query),
    undefined,
  );
  return (
    <form action={action} className="flex items-center gap-1.5">
      <label>
        <span className="sr-only">Name for these filters</span>
        <input
          name="name"
          required
          maxLength={60}
          defaultValue={suggestedName.slice(0, 60)}
          className="h-7 w-52 rounded-md border border-line bg-canvas px-2 text-xs text-ink focus:border-call/60 focus:outline-none"
        />
      </label>
      <button
        type="submit"
        disabled={pending}
        className="h-7 rounded-md border border-line bg-panel px-2.5 text-xs font-medium text-muted hover:text-ink disabled:opacity-50"
      >
        {pending ? "Saving" : "Save filter"}
      </button>
      {state && !state.ok ? <span className="text-xs text-bad">{state.message}</span> : null}
    </form>
  );
}
