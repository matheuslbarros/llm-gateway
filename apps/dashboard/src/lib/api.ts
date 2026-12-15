import "server-only";
import type {
  AlertList,
  CallDetail,
  EditableSettings,
  IssuesReport,
  ModelPrice,
  Page,
  ProjectOverview,
  ProjectSettings,
  ProjectSummary,
  ProvidersReport,
  SavedFilter,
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

/** Days are cut in the dashboard's own time zone, which is yours when it runs on your machine. */
export function dashboardTimeZone(): string {
  return process.env.DASHBOARD_TIME_ZONE || Intl.DateTimeFormat().resolvedOptions().timeZone;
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

function sessionsPath(projectId: string, filters: string, before?: string): string {
  const query = new URLSearchParams(filters);
  query.set("limit", "50");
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
  /** `filters` is the session list's own query string, from `filterQuery`. */
  listSessions: (projectId: string, filters: string, before?: string) =>
    call<Page<SessionSummary>>(sessionsPath(projectId, filters, before)),
  saveFilter: (projectId: string, name: string, query: string) =>
    call<SavedFilter>(`/projects/${encodeURIComponent(projectId)}/filters`, {
      method: "POST",
      body: JSON.stringify({ name, query }),
    }),
  deleteFilter: (projectId: string, filterId: string) =>
    call<undefined>(
      `/projects/${encodeURIComponent(projectId)}/filters/${encodeURIComponent(filterId)}`,
      { method: "DELETE" },
    ),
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
  saveSettings: (projectId: string, settings: EditableSettings) =>
    call<ProjectSettings>(`/projects/${encodeURIComponent(projectId)}/settings`, {
      method: "PUT",
      body: JSON.stringify(settings),
    }),
  listAlerts: (options: { projectId?: string; unreadOnly?: boolean } = {}) => {
    const query = new URLSearchParams({ limit: "100" });
    if (options.projectId) query.set("projectId", options.projectId);
    if (options.unreadOnly) query.set("unread", "1");
    return call<AlertList>(`/alerts?${query}`);
  },
  markAlertsRead: (target: { ids?: string[]; projectId?: string }) =>
    call<undefined>("/alerts/read", { method: "POST", body: JSON.stringify(target) }),
  getProviders: (days: number) => call<ProvidersReport>(`/providers?days=${days}`),
  listPrices: () => call<ModelPrice[]>("/prices"),
  savePrice: (price: Omit<ModelPrice, "effectiveFrom"> & { effectiveFrom?: string }) =>
    call<{ pricedCalls: number }>("/prices", { method: "PUT", body: JSON.stringify(price) }),
};
