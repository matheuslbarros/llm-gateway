import type { Config } from "./config.ts";
import { createMemoryStore } from "./repos/memory.ts";
import { createMongoStore } from "./repos/mongo/store.ts";
import type { Store } from "./repos/types.ts";

export async function openStore(config: Config): Promise<Store> {
  return config.STORE === "memory" ? createMemoryStore() : createMongoStore(config.MONGODB_URI);
}
