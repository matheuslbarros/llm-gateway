import { describe, expect, it } from "vitest";
import { describeFilters, filterQuery, readFilters } from "@/lib/session-filters";

describe("session filters", () => {
  it("reads the address and writes it back in a fixed order", () => {
    const filters = readFilters({
      minCost: "0.5",
      errors: "1",
      q: "  timeout ",
      model: "",
      before: "2026-12-01",
    });
    expect(filters).toEqual({ q: "timeout", errors: true, minCost: "0.5" });
    expect(filterQuery(filters)).toBe("q=timeout&errors=1&minCost=0.5");
    expect(describeFilters(filters)).toBe("“timeout”, with errors, cost at least $0.5");
  });

  it("drops a cost that isn't a number", () => {
    expect(readFilters({ minCost: "abc" })).toEqual({});
    expect(filterQuery({})).toBe("");
  });
});
