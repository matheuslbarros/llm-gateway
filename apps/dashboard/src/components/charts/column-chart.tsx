"use client";

import { useState } from "react";
import { formatTick, formatValue, labelEvery, niceTicks, type Unit } from "@/lib/chart";
import { ChartFrame, type Point, type Series, Tooltip, useWidth } from "./chart-frame";

const HEIGHT = 168;
const TOP = 14;
const AXIS_BAND = 22;
const LEFT = 52;
const RIGHT = 8;
const GAP = 2;

/** A path for a column segment, rounded 4px at its top when it ends the stack. */
function segmentPath(x: number, y: number, width: number, height: number, roundTop: boolean) {
  const r = roundTop ? Math.min(4, height, width / 2) : 0;
  return [
    `M${x},${y + height}`,
    `V${y + r}`,
    r ? `Q${x},${y} ${x + r},${y}` : "",
    `H${x + width - r}`,
    r ? `Q${x + width},${y} ${x + width},${y + r}` : "",
    `V${y + height}`,
    "Z",
  ].join(" ");
}

/** Columns over time, stacked when there is more than one series. */
export function ColumnChart({
  title,
  subtitle,
  series,
  points,
  unit,
}: {
  title: string;
  subtitle?: string;
  series: readonly Series[];
  points: readonly Point[];
  unit: Unit;
}) {
  const { ref, width } = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | undefined>();
  const totals = points.map((p) => series.reduce((acc, s) => acc + (p.values[s.key] ?? 0), 0));
  const ticks = niceTicks(Math.max(0, ...totals));
  const top = ticks.at(-1) ?? 1;
  const plotWidth = Math.max(1, width - LEFT - RIGHT);
  const band = plotWidth / Math.max(1, points.length);
  const barWidth = Math.max(2, Math.min(24, band * 0.62));
  const y = (value: number) => TOP + HEIGHT - (value / top) * HEIGHT;
  const every = labelEvery(points.length, plotWidth);
  const peak = totals.indexOf(Math.max(...totals));
  const activePoint = active === undefined ? undefined : points[active];

  return (
    <ChartFrame title={title} subtitle={subtitle} series={series} points={points} unit={unit}>
      <div ref={ref} className="relative">
        <svg
          width={width}
          height={TOP + HEIGHT + AXIS_BAND}
          role="img"
          aria-label={`${title}: ${points.length} days`}
          onMouseLeave={() => setActive(undefined)}
        >
          {ticks.map((tick) => (
            <g key={tick}>
              <line
                x1={LEFT}
                x2={width - RIGHT}
                y1={y(tick)}
                y2={y(tick)}
                stroke={tick === 0 ? "var(--color-axis)" : "var(--color-grid)"}
                strokeWidth={1}
              />
              <text
                x={LEFT - 8}
                y={y(tick)}
                dy="0.32em"
                textAnchor="end"
                className="fill-faint font-mono text-[10px] tabular-nums"
              >
                {formatTick(tick, unit)}
              </text>
            </g>
          ))}
          {points.map((point, index) => {
            const x = LEFT + index * band + (band - barWidth) / 2;
            let base = 0;
            const visible = series.filter((s) => (point.values[s.key] ?? 0) > 0);
            return (
              <g key={point.label}>
                {active === index ? (
                  <rect
                    x={LEFT + index * band}
                    y={TOP}
                    width={band}
                    height={HEIGHT}
                    className="fill-raised"
                    opacity={0.6}
                  />
                ) : null}
                {visible.map((s, i) => {
                  const value = point.values[s.key] ?? 0;
                  const bottom = y(base);
                  base += value;
                  const segmentTop = y(base);
                  // A 2px gap of panel colour between stacked segments.
                  const height = Math.max(1, bottom - segmentTop - (i > 0 ? GAP : 0));
                  return (
                    <path
                      key={s.key}
                      d={segmentPath(x, segmentTop, barWidth, height, i === visible.length - 1)}
                      fill={s.color}
                    />
                  );
                })}
                {index % every === 0 ? (
                  <text
                    x={LEFT + index * band + band / 2}
                    y={TOP + HEIGHT + 15}
                    textAnchor="middle"
                    className="fill-faint text-[10px]"
                  >
                    {point.label}
                  </text>
                ) : null}
                {index === peak && (totals[index] ?? 0) > 0 && active === undefined ? (
                  <text
                    x={x + barWidth / 2}
                    y={y(totals[index] ?? 0) - 5}
                    textAnchor="middle"
                    className="fill-muted font-mono text-[10px]"
                  >
                    {formatValue(totals[index], unit)}
                  </text>
                ) : null}
                {/* The whole band is the hover and focus target, not just the painted column. */}
                {/* biome-ignore lint/a11y/useSemanticElements: SVG has no button element; focus shows the numbers. */}
                <rect
                  x={LEFT + index * band}
                  y={TOP}
                  width={band}
                  height={HEIGHT + AXIS_BAND}
                  fill="transparent"
                  tabIndex={0}
                  role="button"
                  aria-label={`${point.label}: ${series
                    .map((s) => `${s.name} ${formatValue(point.values[s.key], unit)}`)
                    .join(", ")}`}
                  onMouseEnter={() => setActive(index)}
                  onFocus={() => setActive(index)}
                  onBlur={() => setActive(undefined)}
                  className="outline-none"
                />
              </g>
            );
          })}
        </svg>
        {activePoint && active !== undefined ? (
          <Tooltip
            point={activePoint}
            series={series}
            unit={unit}
            total
            left={Math.min(Math.max(LEFT + active * band + band / 2, 80), width - 80)}
          />
        ) : null}
      </div>
    </ChartFrame>
  );
}
