import type { ProviderName } from "@llm-gateway/shared";

export interface ReliabilitySettings {
  /** Retries per provider after the first try. */
  readonly retryMax: number;
  readonly retryBaseMs: number;
  /** The longest wait between tries, Retry-After included. */
  readonly retryMaxWaitMs: number;
  /** How long one try may wait for the provider's headers. */
  readonly attemptTimeoutMs: number;
  /** How long the gateway keeps trying for one call, across every provider. */
  readonly deadlineMs: number;
  /** Failures in a row that open a provider's breaker. */
  readonly breakerFailures: number;
  /** How long an open breaker skips its provider before one probe call. */
  readonly breakerCooldownMs: number;
}

export const DEFAULT_RELIABILITY: ReliabilitySettings = {
  retryMax: 2,
  retryBaseMs: 500,
  retryMaxWaitMs: 20_000,
  attemptTimeoutMs: 60_000,
  deadlineMs: 180_000,
  breakerFailures: 5,
  breakerCooldownMs: 30_000,
};

/** Statuses worth trying again: timeouts, conflicts, rate limits and server errors. */
export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || (status >= 500 && status !== 501);
}

/** Seconds or an HTTP date, as Retry-After allows. */
export function retryAfterMs(header: string | null, now = Date.now()): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

/** Exponential backoff with full jitter, or the provider's Retry-After when it sent one. */
export function backoffMs(
  attempt: number,
  settings: ReliabilitySettings,
  retryAfter?: number,
  random: () => number = Math.random,
): number {
  if (retryAfter !== undefined) return Math.min(retryAfter, settings.retryMaxWaitMs);
  const ceiling = Math.min(settings.retryMaxWaitMs, settings.retryBaseMs * 2 ** attempt);
  return Math.round(ceiling / 2 + (random() * ceiling) / 2);
}

export type BreakerState = "closed" | "open" | "half_open";

export interface BreakerStatus {
  readonly provider: ProviderName;
  readonly state: BreakerState;
  readonly failures: number;
  readonly openedAt?: string;
  readonly lastError?: string;
}

interface BreakerEntry {
  state: BreakerState;
  failures: number;
  openedAt?: number;
  lastError?: string;
}

/**
 * One breaker per provider. After `breakerFailures` failures in a row it opens and the provider
 * is skipped. When the cool-down ends, one call is let through as a probe: success closes the
 * breaker, failure opens it again.
 */
export function createBreakers(settings: ReliabilitySettings, now: () => number = Date.now) {
  const entries = new Map<ProviderName, BreakerEntry>();

  function entry(provider: ProviderName): BreakerEntry {
    let current = entries.get(provider);
    if (!current) {
      current = { state: "closed", failures: 0 };
      entries.set(provider, current);
    }
    return current;
  }

  return {
    /** True when a call may go to the provider; moves an open breaker to half-open when due. */
    allow(provider: ProviderName): boolean {
      const current = entry(provider);
      if (current.state === "closed") return true;
      // A probe that never reported back (the client hung up) frees its place after a cool-down.
      if (now() - (current.openedAt ?? 0) < settings.breakerCooldownMs) return false;
      current.state = "half_open";
      current.openedAt = now();
      return true;
    },
    success(provider: ProviderName): void {
      const current = entry(provider);
      current.state = "closed";
      current.failures = 0;
      delete current.openedAt;
    },
    failure(provider: ProviderName, message: string): void {
      const current = entry(provider);
      current.failures += 1;
      current.lastError = message;
      if (current.state === "half_open" || current.failures >= settings.breakerFailures) {
        current.state = "open";
        current.openedAt = now();
      }
    },
    status(): BreakerStatus[] {
      return [...entries.entries()].map(([provider, e]) => ({
        provider,
        state: e.state,
        failures: e.failures,
        ...(e.openedAt !== undefined ? { openedAt: new Date(e.openedAt).toISOString() } : {}),
        ...(e.lastError ? { lastError: e.lastError } : {}),
      }));
    },
  };
}

export type Breakers = ReturnType<typeof createBreakers>;
