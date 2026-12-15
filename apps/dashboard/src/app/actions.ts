"use server";

import type { EditableSettings, SavedFilter } from "@llm-gateway/shared";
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
  const contextWindow = readPrice(form, "contextWindow");
  if (contextWindow !== undefined && !(Number.isInteger(contextWindow) && contextWindow > 0)) {
    return { ok: false, message: "The context window must be a whole number of tokens." };
  }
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
      ...(contextWindow ? { contextWindow } : {}),
    }),
  );
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

const THRESHOLD_FIELDS = [
  "toolLoopRepeats",
  "toolErrorStreak",
  "runawayTurnCalls",
  "retryStormTries",
  "costlySessionFactor",
] as const;

/** The alert rules from the settings form, or a message saying which field is wrong. */
function readAlertRules(form: FormData): EditableSettings["alerts"] | string {
  const limit = (field: string) => {
    const raw = String(form.get(field) ?? "").trim();
    return raw ? Number(raw) : undefined;
  };
  const sessionCostUsd = limit("sessionCostUsd");
  const dailyCostUsd = limit("dailyCostUsd");
  for (const value of [sessionCostUsd, dailyCostUsd]) {
    if (value !== undefined && !(value > 0))
      return "A cost limit needs a number above 0, or leave it empty.";
  }
  const webhookUrl = String(form.get("webhookUrl") ?? "").trim();
  if (webhookUrl && !/^https?:\/\//.test(webhookUrl)) {
    return "The webhook needs an address that starts with http:// or https://.";
  }
  return {
    timeZone: String(form.get("timeZone") ?? "UTC").trim() || "UTC",
    seriousIssues: form.get("seriousIssues") === "on",
    ...(sessionCostUsd !== undefined ? { sessionCostUsd } : {}),
    ...(dailyCostUsd !== undefined ? { dailyCostUsd } : {}),
    ...(webhookUrl ? { webhookUrl } : {}),
  };
}

export async function saveSettingsAction(
  projectId: string,
  _previous: ActionResult<EditableSettings> | undefined,
  form: FormData,
): Promise<ActionResult<EditableSettings>> {
  const read = (field: string) => Number(String(form.get(field) ?? "").trim() || Number.NaN);
  const values = Object.fromEntries(THRESHOLD_FIELDS.map((field) => [field, read(field)]));
  const contextPercent = read("contextPercent");
  const retentionDays = read("retentionDays");
  if ([...Object.values(values), contextPercent, retentionDays].some(Number.isNaN)) {
    return { ok: false, message: "Every field needs a number." };
  }
  const alerts = readAlertRules(form);
  if (typeof alerts === "string") return { ok: false, message: alerts };
  const settings: EditableSettings = {
    thresholds: {
      ...(values as Record<(typeof THRESHOLD_FIELDS)[number], number>),
      contextShare: contextPercent / 100,
    },
    retentionDays,
    alerts,
  };
  const result = await run(() => api.saveSettings(projectId, settings));
  if (result.ok) revalidatePath(`/projects/${projectId}`, "layout");
  return result;
}

export async function saveFilterAction(
  projectId: string,
  query: string,
  _previous: ActionResult<SavedFilter> | undefined,
  form: FormData,
): Promise<ActionResult<SavedFilter>> {
  const name = String(form.get("name") ?? "").trim();
  if (!name) return { ok: false, message: "Give the filter a name." };
  const result = await run(() => api.saveFilter(projectId, name, query));
  if (result.ok) revalidatePath(`/projects/${projectId}`);
  return result;
}

export async function deleteFilterAction(projectId: string, filterId: string): Promise<void> {
  await api.deleteFilter(projectId, filterId);
  revalidatePath(`/projects/${projectId}`);
}

export async function markAlertReadAction(alertId: string): Promise<void> {
  await api.markAlertsRead({ ids: [alertId] });
  revalidatePath("/", "layout");
}

export async function markAllAlertsReadAction(projectId?: string): Promise<void> {
  await api.markAlertsRead(projectId ? { projectId } : {});
  revalidatePath("/", "layout");
}
