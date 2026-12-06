export type Clock = {
  readonly now: () => number
  readonly sleep: (ms: number) => Promise<void>
}

export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => Bun.sleep(ms),
}

export type Summary = {
  readonly count: number
  readonly minSeconds: number
  readonly p50Seconds: number
  readonly p95Seconds: number
  readonly maxSeconds: number
  readonly meanSeconds: number
}

export type PollOutcome<T> =
  | { readonly kind: "accepted"; readonly value: T; readonly elapsedMs: number; readonly attempts: number }
  | { readonly kind: "timeout"; readonly last: T | null; readonly elapsedMs: number; readonly attempts: number }

export type PollOptions = {
  readonly intervalMs: number
  readonly timeoutMs: number
  readonly clock?: Clock
}

export namespace Timing {
  export const MAX_PROPAGATION_SECONDS = 60
  export const POLL_INTERVAL_SECONDS = 30
  export const JITTER = 0.2
  export const RETRY_AFTER_FAILURE_SECONDS = 15
  export const MAX_RETRY_DELAY_SECONDS = 120
  export const PR_RUNS = 5
  export const NIGHTLY_RUNS = 30
  const MAX_DOUBLINGS = 8

  export function percentile(samples: readonly number[], fraction: number): number {
    if (samples.length === 0) throw new Error("percentile needs at least one sample")
    if (!(fraction > 0 && fraction <= 1)) throw new Error("percentile fraction must be in (0, 1]")
    const sorted = [...samples].sort((left, right) => left - right)
    const rank = Math.ceil(fraction * sorted.length)
    return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1] ?? 0
  }

  export function summarise(samples: readonly number[]): Summary {
    if (samples.length === 0) throw new Error("summarise needs at least one sample")
    if (samples.some((value) => !Number.isFinite(value) || value < 0)) {
      throw new Error("propagation samples must be finite and non-negative")
    }
    const total = samples.reduce((sum, value) => sum + value, 0)
    return {
      count: samples.length,
      minSeconds: round(Math.min(...samples)),
      p50Seconds: round(percentile(samples, 0.5)),
      p95Seconds: round(percentile(samples, 0.95)),
      maxSeconds: round(Math.max(...samples)),
      meanSeconds: round(total / samples.length),
    }
  }

  export function retryDelaySeconds(consecutiveFailures: number): number {
    if (!Number.isInteger(consecutiveFailures) || consecutiveFailures < 1) {
      throw new Error("retry delays start at the first failure")
    }
    const doublings = Math.min(consecutiveFailures - 1, MAX_DOUBLINGS)
    return Math.min(RETRY_AFTER_FAILURE_SECONDS * 2 ** doublings, MAX_RETRY_DELAY_SECONDS)
  }

  export function jitterBounds(baseSeconds: number): { readonly minSeconds: number; readonly maxSeconds: number } {
    return { minSeconds: round(baseSeconds * (1 - JITTER)), maxSeconds: round(baseSeconds * (1 + JITTER)) }
  }

  export function worstCaseHealthySeconds(): number {
    return jitterBounds(POLL_INTERVAL_SECONDS).maxSeconds
  }

  export function worstCaseWithFailedPolls(failures: number): number {
    if (!Number.isInteger(failures) || failures < 0) throw new Error("failures must be a non-negative integer")
    let total = worstCaseHealthySeconds()
    for (let failure = 1; failure <= failures; failure++) {
      total += jitterBounds(retryDelaySeconds(failure)).maxSeconds
    }
    return round(total)
  }

  export function runsFor(schedule: string | undefined, override: string | undefined): number {
    if (override !== undefined && override.trim() !== "") {
      const parsed = Number(override)
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
        throw new Error("CONFORMANCE_RUNS must be a whole number from 1 to 100")
      }
      return parsed
    }
    return schedule === "nightly" ? NIGHTLY_RUNS : PR_RUNS
  }

  export function withinBound(summary: Summary): boolean {
    return summary.maxSeconds <= MAX_PROPAGATION_SECONDS
  }

  export async function pollUntil<T>(
    probe: () => Promise<T>,
    accept: (value: T) => boolean,
    options: PollOptions,
  ): Promise<PollOutcome<T>> {
    const clock = options.clock ?? systemClock
    const started = clock.now()
    let attempts = 0
    let last: T | null = null
    for (;;) {
      const value = await probe()
      attempts += 1
      last = value
      const elapsedMs = clock.now() - started
      if (accept(value)) return { kind: "accepted", value, elapsedMs, attempts }
      if (elapsedMs + options.intervalMs > options.timeoutMs) {
        return { kind: "timeout", last, elapsedMs, attempts }
      }
      await clock.sleep(options.intervalMs)
    }
  }

  function round(value: number): number {
    return Math.round(value * 1000) / 1000
  }
}
