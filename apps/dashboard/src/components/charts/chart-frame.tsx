"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { formatValue, type Unit } from "@/lib/chart";
import { cn } from "@/lib/utils";

export interface Series {
  readonly key: string;
  readonly name: string;
  /** A CSS colour for the marks. Text never takes it. */
  readonly color: string;
}

export interface Point {
  /** What the axis shows, such as "Dec 14". */
  readonly label: string;
  readonly values: Readonly<Record<string, number | undefined>>;
}

/** The plot's width in pixels, so text stays its real size at any width. */
export function useWidth<T extends HTMLElement>(fallback = 560) {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    setWidth(element.clientWidth || fallback);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.round(entry.contentRect.width));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [fallback]);
  return { ref, width };
}

/** Title, legend and a switch to a table with the same numbers. */
export function ChartFrame({
  title,
  subtitle,
  series,
  points,
  unit,
  legend = "rect",
  children,
}: {
  title: string;
  subtitle?: string;
  series: readonly Series[];
  points: readonly Point[];
  unit: Unit;
  legend?: "rect" | "line";
  children: ReactNode;
}) {
  const [asTable, setAsTable] = useState(false);
  return (
    <figure className="rounded-xl border border-line bg-panel">
      <figcaption className="flex flex-wrap items-start justify-between gap-3 px-4 pt-3">
        <div>
          <p className="text-sm font-semibold text-ink">{title}</p>
          {subtitle ? <p className="text-xs text-muted">{subtitle}</p> : null}
        </div>
        <div className="flex items-center gap-3">
          {series.length > 1 ? (
            <ul className="flex flex-wrap items-center gap-3 text-xs text-muted">
              {series.map((s) => (
                <li key={s.key} className="flex items-center gap-1.5">
                  <span
                    aria-hidden
                    className={legend === "line" ? "h-0.5 w-3 rounded-full" : "size-2.5 rounded-sm"}
                    style={{ background: s.color }}
                  />
                  {s.name}
                </li>
              ))}
            </ul>
          ) : null}
          <button
            type="button"
            onClick={() => setAsTable((value) => !value)}
            aria-pressed={asTable}
            className="rounded-md border border-line px-2 py-0.5 text-[11px] text-muted hover:text-ink"
          >
            {asTable ? "Chart" : "Table"}
          </button>
        </div>
      </figcaption>
      <div className="px-2 pb-3 pt-2">
        {asTable ? <ChartTable series={series} points={points} unit={unit} /> : children}
      </div>
    </figure>
  );
}

function ChartTable({
  series,
  points,
  unit,
}: {
  series: readonly Series[];
  points: readonly Point[];
  unit: Unit;
}) {
  return (
    <div className="max-h-64 overflow-auto px-2">
      <table className="w-full text-xs">
        <thead className="text-left text-faint">
          <tr>
            <th className="py-1 font-medium">Day</th>
            {series.map((s) => (
              <th key={s.key} className="py-1 text-right font-medium">
                {s.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="font-mono tabular-nums">
          {points.map((point) => (
            <tr key={point.label} className="border-t border-line/60">
              <td className="py-1 font-sans text-muted">{point.label}</td>
              {series.map((s) => (
                <td key={s.key} className="py-1 text-right text-ink">
                  {formatValue(point.values[s.key], unit)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** One tooltip for every series at the hovered point: values lead, names follow. */
export function Tooltip({
  point,
  series,
  unit,
  left,
  total,
  className,
}: {
  point: Point;
  series: readonly Series[];
  unit: Unit;
  left: number;
  total?: boolean;
  className?: string;
}) {
  const sum = series.reduce((acc, s) => acc + (point.values[s.key] ?? 0), 0);
  return (
    <div
      role="status"
      className={cn(
        "pointer-events-none absolute top-0 z-10 min-w-36 -translate-x-1/2 rounded-lg border border-line bg-raised px-3 py-2 text-xs shadow-lg",
        className,
      )}
      style={{ left }}
    >
      <p className="mb-1 text-muted">{point.label}</p>
      {series.map((s) => (
        <p key={s.key} className="flex items-center gap-2">
          <span aria-hidden className="h-0.5 w-3 rounded-full" style={{ background: s.color }} />
          <span className="font-semibold text-ink">{formatValue(point.values[s.key], unit)}</span>
          <span className="text-muted">{s.name}</span>
        </p>
      ))}
      {total && series.length > 1 ? (
        <p className="mt-1 border-t border-line pt-1 text-muted">
          <span className="font-semibold text-ink">{formatValue(sum, unit)}</span> in all
        </p>
      ) : null}
    </div>
  );
}
