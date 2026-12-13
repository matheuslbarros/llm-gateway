"use client";

import { useActionState } from "react";
import { createProjectAction } from "@/app/actions";
import { Button } from "@/components/ui/button";

export function CreateProjectForm() {
  const [state, action, pending] = useActionState(createProjectAction, undefined);
  return (
    <div className="space-y-3">
      <form action={action} className="flex gap-2">
        <input
          name="name"
          placeholder="Project name, like Agent harness"
          className="h-9 flex-1 rounded-md border border-line bg-canvas px-3 text-sm text-ink placeholder:text-faint focus:border-call/60 focus:outline-none"
          maxLength={80}
          required
        />
        <Button type="submit" disabled={pending}>
          {pending ? "Creating…" : "Create project"}
        </Button>
      </form>
      {state && !state.ok ? <p className="text-sm text-bad">{state.message}</p> : null}
      {state?.ok ? (
        <div className="rounded-lg border border-warn/30 bg-warn/5 p-3 text-sm">
          <p className="text-ink">
            Key for <strong>{state.data.name}</strong>. Copy it now: only its hash is kept, so it
            can't be shown again.
          </p>
          <code className="mt-2 block select-all break-all rounded-md bg-canvas px-2 py-1.5 font-mono text-xs text-warn">
            {state.data.key}
          </code>
        </div>
      ) : null}
    </div>
  );
}
