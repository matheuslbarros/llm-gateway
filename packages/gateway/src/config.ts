import { z } from "zod";

const configSchema = z.object({
  PORT: z.coerce.number().int().positive().default(4000),
  /** 127.0.0.1 keeps the gateway and its read API off the network. */
  HOST: z.string().default("127.0.0.1"),
  STORE: z.enum(["mongo", "memory"]).default("mongo"),
  MONGODB_URI: z.string().default("mongodb://127.0.0.1:27017/llm_gateway"),
  /** The gateway's own OpenAI key. Clients send their project key instead. */
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_UPSTREAM_URL: z.string().url().default("https://api.openai.com/v1"),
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
