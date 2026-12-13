import type { ModelPrice } from "@llm-gateway/shared";
import type { Store } from "../repos/types.ts";
import { costOf, findPrice } from "./cost.ts";

/**
 * Saves a price, then prices the calls that had none for that model, so a price added after a
 * run still fills in that run's cost. A call keeps the cost it was given: changing a price
 * changes only calls that had no price yet.
 */
export async function savePrice(store: Store, price: ModelPrice): Promise<{ pricedCalls: number }> {
  await store.prices.upsert(price);
  const prices = await store.prices.list();
  const calls = await store.calls.listUnpriced(price.model);
  let pricedCalls = 0;
  for (const call of calls) {
    const match =
      call.usage && findPrice(prices, [call.model, call.requestedModel], call.startedAt);
    if (!match || !call.usage) continue;
    const costUsd = costOf(call.usage, match);
    await store.calls.setCost(call.id, costUsd);
    await store.sessions.addCost(call.sessionId, costUsd, 1);
    pricedCalls += 1;
  }
  return { pricedCalls };
}
