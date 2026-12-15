import type { SavedFilter } from "@llm-gateway/shared";
import { Search, X } from "lucide-react";
import Link from "next/link";
import { deleteFilterAction } from "@/app/actions";
import { SaveFilterForm } from "@/components/save-filter-form";
import { buttonVariants } from "@/components/ui/button";
import { describeFilters, filterQuery, type SessionFilters } from "@/lib/session-filters";
import { cn } from "@/lib/utils";

const inputClass =
  "h-8 rounded-md border border-line bg-canvas px-2.5 text-sm text-ink placeholder:text-faint focus:border-call/60 focus:outline-none";

/**
 * Search and filters for the session list, plus the project's saved filters. The form is a
 * plain GET, so a filtered list has its own address to bookmark or share.
 */
export function SessionFilterBar({
  projectId,
  filters,
  saved,
}: {
  projectId: string;
  filters: SessionFilters;
  saved: readonly SavedFilter[];
}) {
  const basePath = `/projects/${projectId}`;
  const query = filterQuery(filters);
  const active = query.length > 0;
  return (
    <div className="space-y-2.5">
      <search>
        <form action={basePath} className="flex flex-wrap items-center gap-2">
          <label className="relative">
            <span className="sr-only">Search sessions</span>
            <Search className="absolute top-2 left-2.5 size-4 text-faint" aria-hidden />
            <input
              name="q"
              defaultValue={filters.q}
              placeholder="Search titles, keys and messages"
              className={cn(inputClass, "w-72 pl-8")}
            />
          </label>
          <label>
            <span className="sr-only">Model</span>
            <input
              name="model"
              defaultValue={filters.model}
              placeholder="Model"
              className={cn(inputClass, "w-36")}
            />
          </label>
          <label className="flex items-center gap-1.5 text-xs text-muted">
            Cost at least $
            <input
              name="minCost"
              inputMode="decimal"
              defaultValue={filters.minCost}
              placeholder="0.00"
              className={cn(inputClass, "w-20 font-mono")}
            />
          </label>
          <label className="flex items-center gap-1.5 text-xs text-muted">
            <input
              type="checkbox"
              name="errors"
              value="1"
              defaultChecked={filters.errors}
              className="accent-bad"
            />
            Only with errors
          </label>
          <button type="submit" className={buttonVariants({ size: "sm" })}>
            Apply
          </button>
          {active ? (
            <Link href={basePath} className={buttonVariants({ variant: "ghost", size: "sm" })}>
              Clear
            </Link>
          ) : null}
        </form>
      </search>
      {saved.length > 0 || active ? (
        <div className="flex flex-wrap items-center gap-2">
          {saved.map((filter) => (
            <span
              key={filter.id}
              className={cn(
                "inline-flex h-7 items-center rounded-md border text-xs",
                filter.query === query
                  ? "border-call/50 bg-call/10 text-call"
                  : "border-line bg-panel text-muted",
              )}
            >
              <Link
                href={filter.query ? `${basePath}?${filter.query}` : basePath}
                className="px-2.5 hover:text-ink"
                title={filter.query || "no filters"}
              >
                {filter.name}
              </Link>
              <form action={deleteFilterAction.bind(null, projectId, filter.id)}>
                <button
                  type="submit"
                  className="flex h-7 items-center border-l border-line px-1.5 text-faint hover:text-bad"
                  aria-label={`Delete the saved filter ${filter.name}`}
                >
                  <X className="size-3" aria-hidden />
                </button>
              </form>
            </span>
          ))}
          {active && !saved.some((f) => f.query === query) ? (
            <SaveFilterForm
              projectId={projectId}
              query={query}
              suggestedName={describeFilters(filters)}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
