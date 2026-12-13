import type { ModelPrice, Usage } from "@llm-gateway/shared";

/**
 * The price that applies to a model at a time: an exact name first, then the longest price
 * name the model starts with, so a price for `gpt-5.4-nano` also covers the dated snapshot
 * `gpt-5.4-nano-2026-03-05` that the provider reports. Among matches, the newest price that
 * had started by then wins.
 */
export function findPrice(
  prices: readonly ModelPrice[],
  models: readonly string[],
  at: string,
): ModelPrice | undefined {
  const started = prices.filter((p) => p.effectiveFrom <= at);
  for (const model of models) {
    if (!model) continue;
    const exact = newest(started.filter((p) => p.model === model));
    if (exact) return exact;
  }
  for (const model of models) {
    if (!model) continue;
    const prefixed = started.filter((p) => model.startsWith(p.model));
    const longest = Math.max(0, ...prefixed.map((p) => p.model.length));
    const match = newest(prefixed.filter((p) => p.model.length === longest));
    if (match) return match;
  }
  return undefined;
}

function newest(prices: ModelPrice[]): ModelPrice | undefined {
  return prices.sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0];
}

/** Cost in US dollars. Cached and cache-write tokens are part of input tokens, priced apart. */
export function costOf(usage: Usage, price: ModelPrice): number {
  const uncached = Math.max(
    0,
    usage.inputTokens - usage.cachedInputTokens - usage.cacheWriteTokens,
  );
  const total =
    uncached * price.inputPerMillion +
    usage.cachedInputTokens * price.cachedInputPerMillion +
    usage.cacheWriteTokens * price.cacheWritePerMillion +
    usage.outputTokens * price.outputPerMillion;
  return total / 1_000_000;
}
