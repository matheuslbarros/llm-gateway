import { readFile } from "node:fs/promises";
import type { ApiKind, ProviderName } from "@llm-gateway/shared";
import { z } from "zod";
import { HttpError } from "../errors.ts";
import { PROVIDER_NAMES, type ProviderConfig, supports, type Target } from "../providers/index.ts";

const MAX_CHAIN = 3;

const routesSchema = z.object({
  /** The provider for model names with no prefix that aren't Claude models. */
  defaultProvider: z.enum(PROVIDER_NAMES).default("openai"),
  /** Names clients can send as `model`, each mapped to up to three targets tried in order. */
  aliases: z
    .record(
      z.string().min(1),
      z
        .array(z.string().regex(/^(openai|anthropic|openrouter)\/.+/, "use provider/model"))
        .min(1)
        .max(MAX_CHAIN),
    )
    .default({}),
});

export type Routes = z.infer<typeof routesSchema>;

export const DEFAULT_ROUTES: Routes = { defaultProvider: "openai", aliases: {} };

export function parseRoutes(value: unknown): Routes {
  return routesSchema.parse(value);
}

export async function loadRoutes(path: string | undefined): Promise<Routes> {
  if (!path) return DEFAULT_ROUTES;
  const text = await readFile(path, "utf8");
  try {
    return parseRoutes(JSON.parse(text));
  } catch (error) {
    throw new Error(`The routes file ${path} is not valid: ${String(error)}`);
  }
}

export interface Route {
  readonly chain: readonly Target[];
  readonly rule: string;
}

function splitTarget(text: string): Target | undefined {
  const slash = text.indexOf("/");
  if (slash === -1) return undefined;
  const provider = text.slice(0, slash);
  const model = text.slice(slash + 1);
  if (!(PROVIDER_NAMES as readonly string[]).includes(provider) || !model) return undefined;
  return { provider: provider as ProviderName, model };
}

/**
 * Picks the providers for a call, in the order to try them:
 * 1. an alias from the routes file gives its chain;
 * 2. `provider/model` goes to that provider (OpenRouter models keep their own slash, such as
 *    `openrouter/meta-llama/llama-4`);
 * 3. a `claude-` model goes to Anthropic, and any model on `/v1/messages` too;
 * 4. anything else goes to the default provider.
 * Targets that can't answer the client's API, or whose key isn't set, are dropped.
 */
export function resolveRoute(
  model: string,
  api: ApiKind,
  routes: Routes,
  providers: readonly ProviderConfig[],
): Route {
  let chain: Target[];
  let rule: string;
  const alias = routes.aliases[model];
  const direct = splitTarget(model);
  if (alias) {
    chain = alias.map((text) => splitTarget(text)).filter((t): t is Target => t !== undefined);
    rule = `alias:${model}`;
  } else if (direct) {
    chain = [direct];
    rule = "prefix";
  } else if (model.startsWith("claude-") || api === "messages") {
    chain = [{ provider: "anthropic", model }];
    rule = "model-name";
  } else {
    chain = [{ provider: routes.defaultProvider, model }];
    rule = "default";
  }

  const usable = chain.filter((target) => {
    const config = providers.find((p) => p.name === target.provider);
    return config?.apiKey && supports(target.provider, api);
  });
  if (usable.length > 0) return { chain: usable, rule };

  const missingKey = chain.find((t) => !providers.find((p) => p.name === t.provider)?.apiKey);
  if (missingKey && supports(missingKey.provider, api)) {
    throw new HttpError(
      500,
      `The gateway has no API key for ${missingKey.provider}. Set ${missingKey.provider.toUpperCase()}_API_KEY.`,
    );
  }
  throw new HttpError(
    400,
    `No provider for "${model}" can answer ${api}. Check the model name or the routes file.`,
    "invalid_request_error",
  );
}
