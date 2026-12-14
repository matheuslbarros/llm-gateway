import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ColumnChart } from "@/components/charts/column-chart";
import { LineChart } from "@/components/charts/line-chart";
import { formatTick, labelEvery, niceTicks, shortDay } from "@/lib/chart";

afterEach(cleanup);

describe("chart helpers", () => {
  it("rounds axis ticks to clean numbers", () => {
    expect(niceTicks(0.83)).toEqual([0, 0.25, 0.5, 0.75, 1]);
    expect(niceTicks(7)).toEqual([0, 2, 4, 6, 8]);
    expect(niceTicks(0)).toEqual([0, 1]);
  });

  it("writes ticks short and days without a time zone shift", () => {
    expect(formatTick(0.25, "usd")).toBe("$0.25");
    expect(formatTick(2500, "ms")).toBe("2.5 s");
    expect(formatTick(20_000, "count")).toBe("20K");
    expect(shortDay("2026-12-01")).toBe("Dec 1");
  });

  it("thins axis labels so they don't overlap", () => {
    expect(labelEvery(7, 600)).toBe(1);
    expect(labelEvery(90, 600)).toBe(8);
  });
});

const points = [
  { label: "Dec 12", values: { worked: 4, errors: 0 } },
  { label: "Dec 13", values: { worked: 6, errors: 2 } },
  { label: "Dec 14", values: { worked: 0, errors: 0 } },
];

describe("column chart", () => {
  it("shows every series' value for the focused day, and a table with the same numbers", () => {
    render(
      <ColumnChart
        title="Calls per day"
        unit="count"
        series={[
          { key: "worked", name: "Worked", color: "blue" },
          { key: "errors", name: "Errors", color: "red" },
        ]}
        points={points}
      />,
    );
    const day = screen.getByRole("button", { name: "Dec 13: Worked 6, Errors 2" });
    fireEvent.focus(day);
    expect(screen.getByRole("status").textContent).toContain("8 in all");

    fireEvent.click(screen.getByRole("button", { name: "Table" }));
    const rows = screen.getAllByRole("row").map((row) => row.textContent);
    expect(rows).toContain("Dec 1362");
  });
});

describe("line chart", () => {
  it("moves the crosshair with the arrow keys and leaves days with no value empty", () => {
    render(
      <LineChart
        title="Latency per day"
        unit="ms"
        series={[
          { key: "p50", name: "p50", color: "blue" },
          { key: "p95", name: "p95", color: "orange" },
        ]}
        points={[
          { label: "Dec 12", values: { p50: 800, p95: 2000 } },
          { label: "Dec 13", values: {} },
          { label: "Dec 14", values: { p50: 900, p95: 4000 } },
        ]}
      />,
    );
    const slider = screen.getByRole("slider");
    fireEvent.focus(slider);
    expect(screen.getByRole("status").textContent).toContain("4.00 s");
    fireEvent.keyDown(slider, { key: "ArrowLeft" });
    expect(screen.getByRole("status").textContent).toContain("Dec 13");
    expect(screen.getByRole("status").textContent).toContain("–");
  });
});
