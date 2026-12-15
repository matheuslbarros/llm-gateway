import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { type FakeProviderOptions, startFakeProvider } from "@llm-gateway/fake-provider";
import type { ProviderName } from "@llm-gateway/shared";
import OpenAI from "openai";
import { createApp } from "../src/app.ts";
import type { ProviderConfig } from "../src/providers/index.ts";
import { createMemoryStore } from "../src/repos/memory.ts";
import { createAlerter } from "../src/services/alerts.ts";
import { createProject } from "../src/services/projects.ts";
import { createRecorder } from "../src/services/recorder.ts";
import {
  createBreakers,
  DEFAULT_RELIABILITY,
  type ReliabilitySettings,
} from "../src/services/reliability.ts";
import { DEFAULT_ROUTES, parseRoutes, type Routes } from "../src/services/routing.ts";

export interface GatewayOptions extends FakeProviderOptions {
  readonly adminToken?: string;
  /** Point every provider at an address nothing listens on. */
  readonly unreachable?: boolean;
  /** Providers to leave without a key, or to point elsewhere. */
  readonly providers?: Partial<Record<ProviderName, { url?: string; noKey?: boolean }>>;
  readonly routes?: Partial<Routes>;
  readonly reliability?: Partial<ReliabilitySettings>;
}

/** Short waits so retry tests run fast. */
const TEST_RELIABILITY: ReliabilitySettings = {
  ...DEFAULT_RELIABILITY,
  retryBaseMs: 1,
  retryMaxWaitMs: 20,
  attemptTimeoutMs: 2000,
  deadlineMs: 5000,
};

/** A gateway on a random port with a memory store, in front of the fake provider. */
export async function startGateway(options: GatewayOptions = {}) {
  const fake = await startFakeProvider(options);
  const store = createMemoryStore();
  const recorder = createRecorder(store, () => {});
  const webhookCalls: { url: string; body: unknown }[] = [];
  const alerter = createAlerter(store, recorder.live, {
    log: () => {},
    fetch: async (url, init) => {
      webhookCalls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return new Response(null, { status: 204 });
    },
  });
  const providers: ProviderConfig[] = (["openai", "anthropic", "openrouter"] as const).map(
    (name) => {
      const override = options.providers?.[name];
      const baseUrl = options.unreachable ? "http://127.0.0.1:1/v1" : (override?.url ?? fake.url);
      return override?.noKey ? { name, baseUrl } : { name, baseUrl, apiKey: `sk-${name}-secret` };
    },
  );
  const reliability = { ...TEST_RELIABILITY, ...options.reliability };
  const breakers = createBreakers(reliability);
  const app = createApp({
    store,
    recorder,
    storeName: "memory",
    providers,
    routes: parseRoutes({ ...DEFAULT_ROUTES, ...options.routes }),
    reliability,
    breakers,
    ...(options.adminToken ? { adminToken: options.adminToken } : {}),
  });
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  const { project, key } = await createProject(store, "Test project");
  const url = `http://127.0.0.1:${port}`;

  function client(headers: Record<string, string> = {}): OpenAI {
    return new OpenAI({
      baseURL: `${url}/v1`,
      apiKey: key,
      maxRetries: 0,
      defaultHeaders: headers,
    });
  }

  /** Waits for recorded calls and the alert checks they start. */
  async function settled(): Promise<void> {
    await recorder.idle();
    await alerter.idle();
  }

  async function close(): Promise<void> {
    alerter.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fake.close();
  }

  return {
    app,
    url,
    fake,
    store,
    recorder,
    alerter,
    webhookCalls,
    settled,
    breakers,
    project,
    key,
    client,
    close,
  };
}

export type TestGateway = Awaited<ReturnType<typeof startGateway>>;
