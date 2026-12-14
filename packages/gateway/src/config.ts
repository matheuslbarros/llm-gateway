import { z } from "zod";
import type { ProviderConfig } from "./providers/index.ts";
import { DEFAULT_RELIABILITY, type ReliabilitySettings } from "./services/reliability.ts";

const configSchema = z.object({
  PORT: z.coerce.number().int().positive().default(4000),
  /** 127.0.0.1 keeps the gateway and its read API off the network. */
  HOST: z.string().default("127.0.0.1"),
  STORE: z.enum(["mongo", "memory"]).default("mongo"),
  MONGODB_URI: z.string().default("mongodb://127.0.0.1:27017/llm_gateway"),
  /** The gateway's own provider keys. Clients send their project key instead. */
  OPENAI_API_KEY: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  OPENROUTER_API_KEY: z.string().optional(),
  OPENAI_UPSTREAM_URL: z.string().url().default("https://api.openai.com/v1"),
  ANTHROPIC_UPSTREAM_URL: z.string().url().default("https://api.anthropic.com/v1"),
  OPENROUTER_UPSTREAM_URL: z.string().url().default("https://openrouter.ai/api/v1"),
  /** A JSON file with the default provider and model aliases. See routes.example.json. */
  ROUTES_FILE: z.string().optional(),
  RETRY_MAX: z.coerce.number().int().min(0).max(5).default(DEFAULT_RELIABILITY.retryMax),
  RETRY_BASE_MS: z.coerce.number().int().positive().default(DEFAULT_RELIABILITY.retryBaseMs),
  RETRY_MAX_WAIT_MS: z.coerce.number().int().positive().default(DEFAULT_RELIABILITY.retryMaxWaitMs),
  ATTEMPT_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(DEFAULT_RELIABILITY.attemptTimeoutMs),
  REQUEST_DEADLINE_MS: z.coerce.number().int().positive().default(DEFAULT_RELIABILITY.deadlineMs),
  BREAKER_FAILURES: z.coerce.number().int().positive().default(DEFAULT_RELIABILITY.breakerFailures),
  BREAKER_COOLDOWN_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(DEFAULT_RELIABILITY.breakerCooldownMs),
  /** When set, the dashboard's read API needs `Authorization: Bearer <ADMIN_TOKEN>`. */
  ADMIN_TOKEN: z.string().min(16).optional(),
  MAX_BODY_MB: z.coerce.number().positive().default(20),
});

export type Config = z.infer<typeof configSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ""));
  const result = configSchema.safeParse(cleaned);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    throw new Error(`Invalid gateway settings:\n${problems.join("\n")}`);
  }
  return result.data;
}

export function providersFrom(config: Config): ProviderConfig[] {
  function provider(
    name: ProviderConfig["name"],
    baseUrl: string,
    apiKey: string | undefined,
  ): ProviderConfig {
    return { name, baseUrl, ...(apiKey ? { apiKey } : {}) };
  }
  return [
    provider("openai", config.OPENAI_UPSTREAM_URL, config.OPENAI_API_KEY),
    provider("anthropic", config.ANTHROPIC_UPSTREAM_URL, config.ANTHROPIC_API_KEY),
    provider("openrouter", config.OPENROUTER_UPSTREAM_URL, config.OPENROUTER_API_KEY),
  ];
}

export function reliabilityFrom(config: Config): ReliabilitySettings {
  return {
    retryMax: config.RETRY_MAX,
    retryBaseMs: config.RETRY_BASE_MS,
    retryMaxWaitMs: config.RETRY_MAX_WAIT_MS,
    attemptTimeoutMs: config.ATTEMPT_TIMEOUT_MS,
    deadlineMs: config.REQUEST_DEADLINE_MS,
    breakerFailures: config.BREAKER_FAILURES,
    breakerCooldownMs: config.BREAKER_COOLDOWN_MS,
  };
}
