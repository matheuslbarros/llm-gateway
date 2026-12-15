/** The session list's filters, as they appear in its address. */
export interface SessionFilters {
  readonly q?: string;
  readonly model?: string;
  readonly errors?: boolean;
  readonly minCost?: string;
}

type Params = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | undefined {
  const text = (Array.isArray(value) ? value[0] : value)?.trim();
  return text ? text : undefined;
}

export function readFilters(params: Params): SessionFilters {
  const q = first(params.q);
  const model = first(params.model);
  const minCost = first(params.minCost);
  const errors = first(params.errors);
  return {
    ...(q ? { q } : {}),
    ...(model ? { model } : {}),
    ...(errors === "1" ? { errors: true } : {}),
    ...(minCost && Number.isFinite(Number(minCost)) && Number(minCost) >= 0 ? { minCost } : {}),
  };
}

/** The filters as a query string in a fixed order, so the same filters always read the same. */
export function filterQuery(filters: SessionFilters): string {
  const query = new URLSearchParams();
  if (filters.q) query.set("q", filters.q);
  if (filters.model) query.set("model", filters.model);
  if (filters.errors) query.set("errors", "1");
  if (filters.minCost) query.set("minCost", filters.minCost);
  return query.toString();
}

/** A few words that say what the filters keep, for the save box and empty results. */
export function describeFilters(filters: SessionFilters): string {
  const parts: string[] = [];
  if (filters.q) parts.push(`“${filters.q}”`);
  if (filters.model) parts.push(`model ${filters.model}`);
  if (filters.errors) parts.push("with errors");
  if (filters.minCost) parts.push(`cost at least $${filters.minCost}`);
  return parts.join(", ");
}
