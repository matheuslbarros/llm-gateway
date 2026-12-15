import type { Store } from "../repos/types.ts";
import { DEFAULT_SETTINGS } from "./issues.ts";

const BATCH = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Deletes whole sessions whose last call is older than each project's retention, with their
 * calls, bodies and tool steps. Whole sessions only, so a session's totals never point at
 * calls that are gone. Returns how many sessions went.
 */
export async function pruneOldSessions(store: Store, now = new Date()): Promise<number> {
  let deleted = 0;
  for (const project of await store.projects.list()) {
    const days = project.settings?.retentionDays ?? DEFAULT_SETTINGS.retentionDays;
    const before = new Date(now.getTime() - days * DAY_MS).toISOString();
    for (;;) {
      const ids = await store.sessions.listEndedBefore(project.id, before, BATCH);
      if (ids.length === 0) break;
      const callIds = await store.calls.deleteBySessions(ids);
      await store.bodies.deleteByCallIds(callIds);
      await store.toolSteps.deleteBySessions(ids);
      await store.events.deleteBySessions(ids);
      await store.sessions.deleteMany(ids);
      deleted += ids.length;
      if (ids.length < BATCH) break;
    }
  }
  return deleted;
}

/** Prunes now and then every hour until stopped. */
export function startRetention(
  store: Store,
  log: (message: string) => void = console.log,
  everyMs = 60 * 60 * 1000,
): () => void {
  async function run(): Promise<void> {
    try {
      const deleted = await pruneOldSessions(store);
      if (deleted > 0) log(`Retention: deleted ${deleted} old sessions.`);
    } catch (error) {
      log(`Retention failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  void run();
  const timer = setInterval(() => void run(), everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
