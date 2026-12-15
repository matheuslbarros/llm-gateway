import "server-only";
import type {
  CallDetail,
  IssuesReport,
  ModelPrice,
  Page,
  ProjectOverview,
  ProjectSettings,
  ProjectSummary,
  ProvidersReport,
  SessionDetail,
  SessionSummary,
} from "@llm-gateway/shared";

export class GatewayError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function gatewayUrl(): string {
  return (process.env.GATEWAY_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
}

/** Headers that sign a server-side request to the gateway's API. */
export function adminHeaders(): Headers {
  const headers = new Headers();
  if (process.env.ADMIN_TOKEN) headers.set("authorization", `Bearer ${process.env.ADMIN_TOKEN}`);
  return headers;
}

/** Calls the gateway's read API from the server. The admin token never reaches the browser. */
async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (process.env.ADMIN_TOKEN) headers.set("authorization", `Bearer ${process.env.ADMIN_TOKEN}`);
  if (init.body) headers.set("content-type", "application/json");
  let response: Response;
  try {
    response = await fetch(`${gatewayUrl()}/api${path}`, { ...init, headers, cache: "no-store" });
  } catch {
    throw new GatewayError(503, `The gateway isn't answering at ${gatewayUrl()}. Is it running?`);
  }
  const body = (await response.json().catch(() => undefined)) as
    | { error?: { message?: string } }
    | undefined;
  if (!response.ok) {
    throw new GatewayError(
      response.status,
      body?.error?.message ?? `The gateway answered ${response.status}.`,
    );
  }
  return body as T;
}

function sessionsPath(projectId: string, before?: string): string {
  const query = new URLSearchParams({ limit: "50" });
  if (before) query.set("before", before);
  return `/projects/${encodeURIComponent(projectId)}/sessions?${query}`;
}

export const api = {
  listProjects: () => call<ProjectSummary[]>("/projects"),
  createProject: (name: string) =>
    call<{ project: ProjectSummary; key: string }>("/projects", {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  listSessions: (projectId: string, before?: string) =>
    call<Page<SessionSummary>>(sessionsPath(projectId, before)),
  getSession: (sessionId: string) =>
    call<SessionDetail>(`/sessions/${encodeURIComponent(sessionId)}`),
  getCall: (callId: string) => call<CallDetail>(`/calls/${encodeURIComponent(callId)}`),
  getOverview: (projectId: string, days: number, timeZone: string) =>
    call<ProjectOverview>(
      `/projects/${encodeURIComponent(projectId)}/overview?${new URLSearchParams({
        days: String(days),
        tz: timeZone,
      })}`,
    ),
  getIssues: (projectId: string, days: number) =>
    call<IssuesReport>(`/projects/${encodeURIComponent(projectId)}/issues?days=${days}`),
  getSettings: (projectId: string) =>
    call<ProjectSettings>(`/projects/${encodeURIComponent(projectId)}/settings`),
  saveSettings: (projectId: string, settings: ProjectSettings) =>
    call<ProjectSettings>(`/projects/${encodeURIComponent(projectId)}/settings`, {
      method: "PUT",
      body: JSON.stringify(settings),
    }),
  getProviders: (days: number) => call<ProvidersReport>(`/providers?days=${days}`),
  listPrices: () => call<ModelPrice[]>("/prices"),
  savePrice: (price: Omit<ModelPrice, "effectiveFrom"> & { effectiveFrom?: string }) =>
    call<{ pricedCalls: number }>("/prices", { method: "PUT", body: JSON.stringify(price) }),
};
