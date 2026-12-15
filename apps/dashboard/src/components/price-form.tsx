"use client";

import { useActionState } from "react";
import { savePriceAction } from "@/app/actions";
import { Button } from "@/components/ui/button";

const inputClass =
  "h-9 w-full rounded-md border border-line bg-canvas px-3 text-sm text-ink placeholder:text-faint focus:border-call/60 focus:outline-none";

export function PriceForm() {
  const [state, action, pending] = useActionState(savePriceAction, undefined);
  return (
    <form action={action} className="space-y-3">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-6">
        <label className="col-span-2 space-y-1 text-xs text-muted md:col-span-1">
          Model name or prefix
          <input name="model" placeholder="gpt-5.4-nano" className={inputClass} required />
        </label>
        <label className="space-y-1 text-xs text-muted">
          Input, $ per 1M
          <input name="input" inputMode="decimal" className={inputClass} required />
        </label>
        <label className="space-y-1 text-xs text-muted">
          Cached input, $ per 1M
          <input
            name="cached"
            inputMode="decimal"
            placeholder="same as input"
            className={inputClass}
          />
        </label>
        <label className="space-y-1 text-xs text-muted">
          Output, $ per 1M
          <input name="output" inputMode="decimal" className={inputClass} required />
        </label>
        <label className="space-y-1 text-xs text-muted">
          Context window, tokens
          <input
            name="contextWindow"
            inputMode="numeric"
            placeholder="optional"
            className={inputClass}
          />
        </label>
        <label className="space-y-1 text-xs text-muted">
          From date
          <input name="effectiveFrom" type="date" className={inputClass} />
        </label>
      </div>
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save price"}
        </Button>
        {state && !state.ok ? <p className="text-sm text-bad">{state.message}</p> : null}
        {state?.ok ? (
          <p className="text-sm text-good">
            Saved. {state.data.pricedCalls} earlier calls now have a cost.
          </p>
        ) : null}
      </div>
    </form>
  );
}
