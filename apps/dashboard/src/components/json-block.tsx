import { prettyJson } from "@/lib/format";

export function JsonBlock({ value }: { value: unknown }) {
  return (
    <pre className="max-h-[70vh] overflow-auto rounded-lg border border-line bg-canvas p-3 font-mono text-[11px] leading-relaxed text-muted">
      {prettyJson(value)}
    </pre>
  );
}
