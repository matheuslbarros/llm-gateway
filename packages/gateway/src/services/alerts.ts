import type { Alert, AlertRules, LiveEvent, ProjectSettings } from "@llm-gateway/shared";
import type { Store } from "../repos/types.ts";
import { mergeToolEvents } from "./events.ts";
import { detectSessionIssues, isSerious, projectSettings } from "./issues.ts";
import type { LiveFeed } from "./live.ts";
import { dayIn } from "./stats.ts";

const WEBHOOK_TIMEOUT_MS = 5000;
/** Enough calls back to cover today in any time zone. */
const DAY_WINDOW_MS = 26 * 60 * 60 * 1000;

export interface AlerterOptions {
  readonly log?: (message: string) => void;
  readonly fetch?: typeof fetch;
  readonly now?: () => Date;
}

function usd(amount: number): string {
  return `$${amount.toFixed(amount < 1 ? 4 : 2)}`;
}

/**
 * Watches the live feed and checks a session's cost, the project's spend today and the
 * session's serious issues after each call or reported step. Each finding is raised once: it
 * is stored, pushed to the dashboard and, when the project has a webhook, posted there.
 */
export function createAlerter(store: Store, live: LiveFeed, options: AlerterOptions = {}) {
  const log = options.log ?? console.error;
  const send = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  /** One check at a time per project, so a burst of calls doesn't run the same sums at once. */
  const queues = new Map<string, Promise<void>>();
  /** Sessions waiting for a check, so ten calls in a row cost one check. */
  const waiting = new Map<string, Set<string>>();

  async function sessionAlerts(projectId: string, sessionId: string, settings: ProjectSettings) {
    const rules = settings.alerts;
    const found: Alert[] = [];
    const session = await store.sessions.findById(sessionId);
    if (!session) return found;
    const base = { projectId, sessionId, sessionTitle: session.title };

    if (rules.sessionCostUsd !== undefined && session.costUsd > rules.sessionCostUsd) {
      found.push({
        ...base,
        id: `${sessionId}:session_cost`,
        kind: "session_cost",
        at: session.lastAt,
        message: `This session has cost ${usd(session.costUsd)}, above your ${usd(rules.sessionCostUsd)} limit for one session.`,
      });
    }

    if (rules.seriousIssues) {
      const [calls, recordedSteps, events, prices] = await Promise.all([
        store.calls.listBySession(sessionId),
        store.toolSteps.listBySession(sessionId),
        store.events.listBySessions([sessionId]),
        store.prices.list(),
      ]);
      const { steps } = mergeToolEvents(recordedSteps, events);
      const issues = detectSessionIssues(
        { session, calls, toolSteps: steps },
        settings.thresholds,
        prices,
      );
      for (const issue of issues.filter((i) => isSerious(i.kind))) {
        found.push({
          ...base,
          id: `issue:${issue.id}`,
          kind: "serious_issue",
          issueKind: issue.kind,
          ...(issue.callId ? { callId: issue.callId } : {}),
          at: issue.at,
          message: issue.message,
        });
      }
    }
    return found;
  }

  async function dailyAlert(projectId: string, rules: AlertRules): Promise<Alert | undefined> {
    if (rules.dailyCostUsd === undefined) return undefined;
    const at = now();
    const today = dayIn(at, rules.timeZone);
    const calls = await store.calls.listSince(
      new Date(at.getTime() - DAY_WINDOW_MS).toISOString(),
      projectId,
    );
    const spent = calls
      .filter((call) => dayIn(call.startedAt, rules.timeZone) === today)
      .reduce((sum, call) => sum + (call.costUsd ?? 0), 0);
    if (spent <= rules.dailyCostUsd) return undefined;
    return {
      id: `${projectId}:daily_cost:${today}`,
      kind: "daily_cost",
      projectId,
      at: at.toISOString(),
      message: `The project has spent ${usd(spent)} today (${today}), above your ${usd(rules.dailyCostUsd)} daily limit.`,
    };
  }

  async function postWebhook(url: string, alert: Alert): Promise<void> {
    try {
      const res = await send(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        // `text` lets chat webhooks such as Slack's show the alert as is.
        body: JSON.stringify({ text: `LLM gateway alert: ${alert.message}`, alert }),
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      });
      if (!res.ok) log(`Alert webhook answered ${res.status}.`);
    } catch (error) {
      log(`Alert webhook failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function check(projectId: string): Promise<void> {
    const sessionIds = waiting.get(projectId) ?? new Set<string>();
    waiting.delete(projectId);
    const project = await store.projects.findById(projectId);
    if (!project) return;
    const settings = projectSettings(project);
    const rules = settings.alerts;
    const found: Alert[] = [];
    for (const sessionId of sessionIds) {
      found.push(...(await sessionAlerts(projectId, sessionId, settings)));
    }
    const daily = await dailyAlert(projectId, rules);
    if (daily) found.push(daily);

    for (const alert of found) {
      if (!(await store.alerts.insertIfNew(alert))) continue;
      live.publish({
        type: "alert.raised",
        projectId,
        sessionId: alert.sessionId ?? "",
        itemId: alert.id,
        at: alert.at,
      });
      if (rules.webhookUrl) await postWebhook(rules.webhookUrl, alert);
    }
  }

  function enqueue(projectId: string, sessionId: string): void {
    const pending = waiting.get(projectId);
    if (pending) {
      pending.add(sessionId);
      return;
    }
    waiting.set(projectId, new Set([sessionId]));
    const previous = queues.get(projectId) ?? Promise.resolve();
    const next = previous
      .then(() => check(projectId))
      .catch((error: unknown) => {
        log(`Alert check failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    queues.set(projectId, next);
    void next.finally(() => {
      if (queues.get(projectId) === next) queues.delete(projectId);
    });
  }

  const stop = live.subscribe(function onLiveEvent(event: LiveEvent) {
    if ((event.type === "call.recorded" || event.type === "step.recorded") && event.sessionId) {
      enqueue(event.projectId, event.sessionId);
    }
  });

  /** Resolves once every check that was asked for has run. */
  async function idle(): Promise<void> {
    while (queues.size > 0) await Promise.all([...queues.values()]);
  }

  return { idle, stop };
}

export type Alerter = ReturnType<typeof createAlerter>;
