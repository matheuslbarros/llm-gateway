import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { type FakeProviderOptions, startFakeProvider } from "@llm-gateway/fake-provider";
import OpenAI from "openai";
import { createApp } from "../src/app.ts";
import { createMemoryStore } from "../src/repos/memory.ts";
import { createProject } from "../src/services/projects.ts";
import { createRecorder } from "../src/services/recorder.ts";

export interface GatewayOptions extends FakeProviderOptions {
  readonly adminToken?: string;
  /** Point the gateway at an address nothing listens on. */
  readonly unreachable?: boolean;
}

/** A gateway on a random port with a memory store, in front of the fake provider. */
export async function startGateway(options: GatewayOptions = {}) {
  const fake = await startFakeProvider(options);
  const store = createMemoryStore();
  const recorder = createRecorder(store, () => {});
  const app = createApp({
    store,
    recorder,
    storeName: "memory",
    upstream: {
      name: "openai",
      baseUrl: options.unreachable ? "http://127.0.0.1:1/v1" : fake.url,
      apiKey: "sk-upstream-secret",
    },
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

  async function close(): Promise<void> {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fake.close();
  }

  return { app, url, fake, store, recorder, project, key, client, close };
}

export type TestGateway = Awaited<ReturnType<typeof startGateway>>;
