import { cn } from "@/lib/utils";

export function Stat({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: "bad" | "warn";
}) {
  return (
    <div className="rounded-lg border border-line bg-panel px-3.5 py-2.5">
      <p className="text-[11px] font-medium uppercase tracking-wide text-faint">{label}</p>
      <p
        className={cn(
          "mt-1 font-mono text-lg tabular-nums text-ink",
          tone === "bad" && "text-bad",
          tone === "warn" && "text-warn",
        )}
      >
        {value}
      </p>
      {hint ? <p className="mt-0.5 text-xs text-faint">{hint}</p> : null}
    </div>
  );
}
