"use server";

import { revalidatePath } from "next/cache";
import { api, GatewayError } from "@/lib/api";

export type ActionResult<T> = { ok: true; data: T } | { ok: false; message: string };

async function run<T>(work: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await work() };
  } catch (error) {
    if (error instanceof GatewayError) return { ok: false, message: error.message };
    throw error;
  }
}

export async function createProjectAction(
  _previous: ActionResult<{ name: string; key: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ name: string; key: string }>> {
  const name = String(form.get("name") ?? "").trim();
  if (!name) return { ok: false, message: "Give the project a name." };
  const result = await run(() => api.createProject(name));
  if (!result.ok) return result;
  revalidatePath("/");
  return { ok: true, data: { name: result.data.project.name, key: result.data.key } };
}

function readPrice(form: FormData, field: string): number | undefined {
  const raw = String(form.get(field) ?? "").trim();
  if (!raw) return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : Number.NaN;
}

export async function savePriceAction(
  _previous: ActionResult<{ pricedCalls: number }> | undefined,
  form: FormData,
): Promise<ActionResult<{ pricedCalls: number }>> {
  const model = String(form.get("model") ?? "").trim();
  const input = readPrice(form, "input");
  const cached = readPrice(form, "cached");
  const output = readPrice(form, "output");
  const effectiveFrom = String(form.get("effectiveFrom") ?? "").trim();
  if (!model || input === undefined || output === undefined) {
    return { ok: false, message: "Model, input price and output price are needed." };
  }
  if ([input, cached, output].some((value) => Number.isNaN(value))) {
    return { ok: false, message: "Prices must be numbers of zero or more." };
  }
  const result = await run(() =>
    api.savePrice({
      model,
      inputPerMillion: input,
      cachedInputPerMillion: cached ?? input,
      cacheWritePerMillion: input,
      outputPerMillion: output,
      ...(effectiveFrom ? { effectiveFrom } : {}),
    }),
  );
  if (result.ok) revalidatePath("/", "layout");
  return result;
}
