"use client";

import { type KeyboardEvent, type PointerEvent, useState } from "react";
import { formatTick, labelEvery, niceTicks, type Unit } from "@/lib/chart";
import { ChartFrame, type Point, type Series, Tooltip, useWidth } from "./chart-frame";

const HEIGHT = 168;
const TOP = 14;
const AXIS_BAND = 22;
const LEFT = 52;
const RIGHT = 60;

/** Lines over time with a crosshair. Days with no value break the line instead of dropping to 0. */
export function LineChart({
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
  const values = points.flatMap((p) => series.map((s) => p.values[s.key] ?? 0));
  const ticks = niceTicks(Math.max(0, ...values));
  const top = ticks.at(-1) ?? 1;
  const plotWidth = Math.max(1, width - LEFT - RIGHT);
  const step = points.length > 1 ? plotWidth / (points.length - 1) : 0;
  const x = (index: number) => (points.length > 1 ? LEFT + index * step : LEFT + plotWidth / 2);
  const y = (value: number) => TOP + HEIGHT - (value / top) * HEIGHT;
  const every = labelEvery(points.length, plotWidth);

  function paths(key: string): string[] {
    const runs: string[] = [];
    let current = "";
    points.forEach((point, index) => {
      const value = point.values[key];
      if (value === undefined) {
        if (current) runs.push(current);
        current = "";
        return;
      }
      current += `${current ? "L" : "M"}${x(index)},${y(value)} `;
    });
    if (current) runs.push(current);
    return runs;
  }

  function lastIndex(key: string): number {
    for (let i = points.length - 1; i >= 0; i -= 1) {
      if (points[i]?.values[key] !== undefined) return i;
    }
    return -1;
  }

  function pick(event: PointerEvent<SVGRectElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const offset = event.clientX - box.left;
    const index = step > 0 ? Math.round(offset / step) : 0;
    setActive(Math.min(points.length - 1, Math.max(0, index)));
  }

  function onKey(event: KeyboardEvent<SVGRectElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const move = event.key === "ArrowLeft" ? -1 : 1;
    setActive((index) =>
      Math.min(points.length - 1, Math.max(0, (index ?? points.length - 1) + move)),
    );
  }

  const ends = series
    .map((s) => ({ series: s, index: lastIndex(s.key) }))
    .filter((end) => end.index >= 0)
    .map((end) => ({ ...end, y: y(points[end.index]?.values[end.series.key] ?? 0) }));
  // End labels only when they sit apart; otherwise the legend names the lines.
  const labelsFit = ends.every((a, i) => ends.every((b, j) => i === j || Math.abs(a.y - b.y) > 14));
  const activePoint = active === undefined ? undefined : points[active];

  return (
    <ChartFrame
      title={title}
      subtitle={subtitle}
      series={series}
      points={points}
      unit={unit}
      legend="line"
    >
      <div ref={ref} className="relative">
        <svg
          width={width}
          height={TOP + HEIGHT + AXIS_BAND}
          role="img"
          aria-label={`${title}: ${points.length} days`}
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
          {points.map((point, index) =>
            index % every === 0 ? (
              <text
                key={point.label}
                x={x(index)}
                y={TOP + HEIGHT + 15}
                textAnchor="middle"
                className="fill-faint text-[10px]"
              >
                {point.label}
              </text>
            ) : null,
          )}
          {active !== undefined ? (
            <line
              x1={x(active)}
              x2={x(active)}
              y1={TOP}
              y2={TOP + HEIGHT}
              stroke="var(--color-axis)"
              strokeWidth={1}
            />
          ) : null}
          {series.map((s) => (
            <g key={s.key}>
              {paths(s.key).map((d) => (
                <path
                  key={d}
                  d={d}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              ))}
              {/* A lone day has no line to draw, so it gets a dot. */}
              {points.map((point, index) => {
                const value = point.values[s.key];
                const alone =
                  value !== undefined &&
                  points[index - 1]?.values[s.key] === undefined &&
                  points[index + 1]?.values[s.key] === undefined;
                const show = alone || index === active || index === lastIndex(s.key);
                return value !== undefined && show ? (
                  <circle
                    key={point.label}
                    cx={x(index)}
                    cy={y(value)}
                    r={4}
                    fill={s.color}
                    stroke="var(--color-panel)"
                    strokeWidth={2}
                  />
                ) : null;
              })}
            </g>
          ))}
          {labelsFit && active === undefined
            ? ends.map((end) => (
                <text
                  key={end.series.key}
                  x={x(end.index) + 8}
                  y={end.y}
                  dy="0.32em"
                  className="fill-muted text-[10px]"
                >
                  {end.series.name}
                </text>
              ))
            : null}
          <rect
            x={LEFT}
            y={TOP}
            width={plotWidth}
            height={HEIGHT}
            fill="transparent"
            tabIndex={0}
            role="slider"
            aria-label={`${title}, use the arrow keys to move between days`}
            aria-valuemin={0}
            aria-valuemax={Math.max(0, points.length - 1)}
            aria-valuenow={active ?? points.length - 1}
            aria-valuetext={activePoint?.label}
            onPointerMove={pick}
            onPointerLeave={() => setActive(undefined)}
            onFocus={() => setActive(points.length - 1)}
            onBlur={() => setActive(undefined)}
            onKeyDown={onKey}
            className="outline-none"
          />
        </svg>
        {activePoint && active !== undefined ? (
          <Tooltip
            point={activePoint}
            series={series}
            unit={unit}
            left={Math.min(Math.max(x(active), 80), width - 80)}
          />
        ) : null}
      </div>
    </ChartFrame>
  );
}
