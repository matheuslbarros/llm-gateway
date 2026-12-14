/** Plain helpers for the charts, kept apart from React so they test easily. */
import { formatCost, formatDuration } from "./format";

export type Unit = "usd" | "count" | "ms";

/** Rounded axis ticks from 0 up to a clean number at or above `max`. */
export function niceTicks(max: number, count = 4): number[] {
  if (!(max > 0)) return [0, 1];
  const rough = max / count;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * power >= rough) ?? 10) * power;
  const steps = Math.ceil(Number((max / step).toPrecision(12)));
  return Array.from({ length: steps + 1 }, (_, index) => Number((index * step).toPrecision(12)));
}

/** A value as the tooltip and table show it. */
export function formatValue(value: number | undefined, unit: Unit): string {
  if (value === undefined) return "–";
  if (unit === "usd") return formatCost(value);
  if (unit === "ms") return formatDuration(value);
  return value.toLocaleString("en-US");
}

/** A shorter value for axis ticks: $0.25, 1.2K, 3 s. */
export function formatTick(value: number, unit: Unit): string {
  if (value === 0) return unit === "usd" ? "$0" : "0";
  if (unit === "usd") {
    if (value >= 1) return `$${value.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
    return `$${Number(value.toPrecision(2))}`;
  }
  if (unit === "ms")
    return value >= 1000 ? `${Number((value / 1000).toPrecision(3))} s` : `${value} ms`;
  if (value >= 10_000) return `${Number((value / 1000).toPrecision(3))}K`;
  return value.toLocaleString("en-US");
}

/** "Dec 14" from "2026-12-14", without shifting the day through a time zone. */
export function shortDay(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, date ?? 1)).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** Shows every n-th label so labels about `minGap` pixels wide don't overlap. */
export function labelEvery(count: number, width: number, minGap = 48): number {
  if (count <= 0 || width <= 0) return 1;
  return Math.max(1, Math.ceil((count * minGap) / width));
}
