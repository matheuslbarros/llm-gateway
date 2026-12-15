import { createApp } from "./app.ts";
import { loadConfig, providersFrom, reliabilityFrom } from "./config.ts";
import { createAlerter } from "./services/alerts.ts";
import { createRecorder } from "./services/recorder.ts";
import { createBreakers } from "./services/reliability.ts";
import { startRetention } from "./services/retention.ts";
import { loadRoutes } from "./services/routing.ts";
import { openStore } from "./store.ts";

async function main(): Promise<void> {
  const config = loadConfig();
  const store = await openStore(config);
  const recorder = createRecorder(store);
  const alerter = createAlerter(store, recorder.live);
  const providers = providersFrom(config);
  const routes = await loadRoutes(config.ROUTES_FILE);
  const reliability = reliabilityFrom(config);
  const app = createApp({
    store,
    recorder,
    storeName: config.STORE,
    providers,
    routes,
    reliability,
    breakers: createBreakers(reliability),
    ...(config.ADMIN_TOKEN ? { adminToken: config.ADMIN_TOKEN } : {}),
    maxBodyMb: config.MAX_BODY_MB,
  });
  const server = app.listen(config.PORT, config.HOST, () => {
    console.log(`LLM gateway on http://${config.HOST}:${config.PORT} (store: ${config.STORE})`);
    const configured = providers.filter((p) => p.apiKey).map((p) => p.name);
    console.log(
      configured.length > 0
        ? `Providers with keys: ${configured.join(", ")}. Default provider: ${routes.defaultProvider}.`
        : "No provider key is set: calls will fail until one is (OPENAI_API_KEY, ANTHROPIC_API_KEY or OPENROUTER_API_KEY).",
    );
    if (config.STORE === "memory") console.log("Memory store: everything is lost on restart.");
  });
  const stopRetention = startRetention(store);

  async function shutdown(): Promise<void> {
    stopRetention();
    server.close();
    await recorder.idle();
    await alerter.idle();
    alerter.stop();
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
