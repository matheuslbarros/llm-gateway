import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createRecorder } from "./services/recorder.ts";
import { openStore } from "./store.ts";

async function main(): Promise<void> {
  const config = loadConfig();
  const store = await openStore(config);
  const recorder = createRecorder(store);
  const app = createApp({
    store,
    recorder,
    storeName: config.STORE,
    upstream: {
      name: "openai",
      baseUrl: config.OPENAI_UPSTREAM_URL,
      ...(config.OPENAI_API_KEY ? { apiKey: config.OPENAI_API_KEY } : {}),
    },
    ...(config.ADMIN_TOKEN ? { adminToken: config.ADMIN_TOKEN } : {}),
    maxBodyMb: config.MAX_BODY_MB,
  });
  const server = app.listen(config.PORT, config.HOST, () => {
    console.log(`LLM gateway on http://${config.HOST}:${config.PORT} (store: ${config.STORE})`);
    if (!config.OPENAI_API_KEY)
      console.log("OPENAI_API_KEY is not set: calls will fail until it is.");
    if (config.STORE === "memory") console.log("Memory store: everything is lost on restart.");
  });

  async function shutdown(): Promise<void> {
    server.close();
    await recorder.idle();
    await store.close();
    process.exit(0);
  }
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
