import { DeviceClient } from "./client-key"
import { Timing, type Clock, type Summary, systemClock } from "./timing"

export type GatewayVerdict = {
  readonly status: number
  readonly code: string | null
  readonly carriedCertificate: boolean
  readonly at: number
}

export type RefusalTiming = {
  readonly revokedAt: string
  readonly refusedAt: string
  readonly seconds: number
  readonly attempts: number
}

export type PropagationRun = RefusalTiming & { readonly index: number }

export type RegistrationOutcome = "registered" | "blocked" | "cap_reached" | "rate_limited" | "refused"

const GATE_REFUSALS: ReadonlySet<number> = new Set([0, 401, 403, 429, 503])

type WaitOptions = {
  readonly what: string
  readonly clock?: Clock
  readonly intervalMs: number
  readonly timeoutMs: number
}

export namespace Steps {
  export function admitted(verdict: GatewayVerdict, options: { readonly requireCertificate?: boolean } = {}): boolean {
    if (DeviceClient.isDeviceRefusal(verdict.code)) return false
    if (GATE_REFUSALS.has(verdict.status)) return false
    return !options.requireCertificate || verdict.carriedCertificate
  }

  export async function timeRefusal(input: {
    readonly revoke: () => Promise<void>
    readonly probe: () => Promise<GatewayVerdict>
    readonly expectCode: string
    readonly clock?: Clock
    readonly intervalMs: number
    readonly timeoutMs: number
  }): Promise<RefusalTiming> {
    const clock = input.clock ?? systemClock
    await input.revoke()
    const revokedAt = clock.now()
    const outcome = await Timing.pollUntil(input.probe, (verdict) => verdict.code === input.expectCode, {
      intervalMs: input.intervalMs,
      timeoutMs: input.timeoutMs,
      clock,
    })
    if (outcome.kind === "timeout") {
      const last = outcome.last
      throw new Error(
        `the gateway did not refuse with ${input.expectCode} within ${input.timeoutMs / 1000} s; last answer ${last?.status ?? "none"} ${last?.code ?? ""}`.trim(),
      )
    }
    const refusedAt = outcome.value.at
    return {
      revokedAt: new Date(revokedAt).toISOString(),
      refusedAt: new Date(refusedAt).toISOString(),
      seconds: (refusedAt - revokedAt) / 1000,
      attempts: outcome.attempts,
    }
  }

  export async function awaitState<T>(
    read: () => Promise<T>,
    accept: (value: T) => boolean,
    options: WaitOptions,
  ): Promise<T> {
    const outcome = await Timing.pollUntil(read, accept, {
      intervalMs: options.intervalMs,
      timeoutMs: options.timeoutMs,
      clock: options.clock ?? systemClock,
    })
    if (outcome.kind === "accepted") return outcome.value
    throw new Error(
      `timed out after ${outcome.elapsedMs / 1000} s waiting for ${options.what}; last value ${JSON.stringify(outcome.last)}`,
    )
  }

  export async function propagationRuns(input: {
    readonly count: number
    readonly clock?: Clock
    readonly phaseDelayMs: (index: number) => number
    readonly runOnce: (index: number) => Promise<RefusalTiming>
  }): Promise<{ readonly runs: readonly PropagationRun[]; readonly summary: Summary }> {
    if (!Number.isInteger(input.count) || input.count < 1) throw new Error("run at least one revocation")
    const clock = input.clock ?? systemClock
    const runs: PropagationRun[] = []
    for (let index = 0; index < input.count; index++) {
      await clock.sleep(input.phaseDelayMs(index))
      const timing = await input.runOnce(index)
      runs.push({ index, ...timing })
    }
    return { runs, summary: Timing.summarise(runs.map((run) => run.seconds)) }
  }

  export function phaseDelayMs(random: () => number, pollIntervalSeconds: number): number {
    const fraction = Math.min(Math.max(random(), 0), 0.999999)
    return Math.floor(fraction * pollIntervalSeconds * 1000)
  }

  export function registrationOutcome(status: number, body: unknown): RegistrationOutcome {
    const code = typeof body === "object" && body !== null && "code" in body ? (body as { code: unknown }).code : null
    if (status === 200) return "registered"
    if (status === 403 && code === "user_key_blocked") return "blocked"
    if (status === 409 && code === "user_key_cap_reached") return "cap_reached"
    if (status === 429) return "rate_limited"
    return "refused"
  }

  export function feedPollIntervals(
    times: readonly number[],
    options: { readonly minimumSeconds?: number } = {},
  ): number[] {
    const minimumMs = (options.minimumSeconds ?? 0) * 1000
    const intervals: number[] = []
    let previous: number | null = null
    for (const time of times) {
      if (previous === null) {
        previous = time
        continue
      }
      if (time - previous < minimumMs) continue
      intervals.push((time - previous) / 1000)
      previous = time
    }
    return intervals
  }
}
