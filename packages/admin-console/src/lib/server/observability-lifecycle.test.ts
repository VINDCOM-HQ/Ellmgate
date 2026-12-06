import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { ObservabilityConsoleModule } from "@vindcom/platform-core/enterprise-contracts/observability-console"

const logged: Array<{ level: string; message: string }> = []

mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    error: (message: string) => logged.push({ level: "error", message }),
    warn: (message: string) => logged.push({ level: "warn", message }),
    info: (message: string) => logged.push({ level: "info", message }),
  },
}))

const { EnterpriseEditionRequired } = await import("#lib/server/enterprise/errors.ts")
const { OBSERVABILITY_CONSOLE_SPECIFIER } = await import("#lib/server/enterprise/loaders/observability-console.ts")
const {
  CONSOLE_SHUTDOWN_EVENT,
  OBSERVABILITY_JOBS_INITIAL_RETRY_MS,
  OBSERVABILITY_JOBS_MAX_RETRY_MS,
  nextObservabilityRetryDelay,
  startObservabilityBackgroundJobs,
  stopObservabilityBackgroundJobs,
} = await import("./observability-lifecycle")

type JobsSource = Pick<ObservabilityConsoleModule, "backgroundJobs">
type Timer = ReturnType<typeof setTimeout>

function jobs() {
  const start = mock(() => undefined)
  const stop = mock(() => undefined)
  const source: JobsSource = { backgroundJobs: { start, stop } }
  return { source, start, stop }
}

function absentError() {
  return new EnterpriseEditionRequired({
    cause: Object.assign(new Error("Cannot find module"), {
      code: "ERR_MODULE_NOT_FOUND",
      specifier: OBSERVABILITY_CONSOLE_SPECIFIER,
    }),
  })
}

function brokenError() {
  return new EnterpriseEditionRequired({ cause: new SyntaxError("Unexpected token") })
}

function fakeClock() {
  const pending: Array<{ run: () => void; delayMs: number; timer: Timer }> = []
  const cancelled: Timer[] = []
  const schedule = (run: () => void, delayMs: number): Timer => {
    const timer = setTimeout(() => undefined, 0)
    clearTimeout(timer)
    pending.push({ run, delayMs, timer })
    return timer
  }
  const cancel = (timer: Timer) => {
    cancelled.push(timer)
  }
  const fireNext = async () => {
    const next = pending.shift()
    next?.run()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return { pending, cancelled, schedule, cancel, fireNext }
}

function shutdownSignal() {
  const listeners = new Map<string, () => void>()
  return {
    once: (event: string, listener: () => void) => listeners.set(event, listener),
    emit: (event: string) => listeners.get(event)?.(),
  }
}

beforeEach(() => {
  logged.length = 0
})

afterEach(() => {
  stopObservabilityBackgroundJobs()
})

describe("startObservabilityBackgroundJobs", () => {
  it("starts the Enterprise background jobs when the module is installed", async () => {
    const { source, start } = jobs()
    const result = await startObservabilityBackgroundJobs({ load: async () => source, shutdown: shutdownSignal() })
    expect(result).toBe("started")
    expect(start).toHaveBeenCalledTimes(1)
    expect(logged).toEqual([])
  })

  it("starts nothing, schedules no retry and logs once at info in Community", async () => {
    const clock = fakeClock()
    let loads = 0
    const result = await startObservabilityBackgroundJobs({
      load: () => {
        loads += 1
        return Promise.reject(absentError())
      },
      schedule: clock.schedule,
      shutdown: shutdownSignal(),
    })
    expect(result).toBe("edition_absent")
    expect(loads).toBe(1)
    expect(clock.pending).toEqual([])
    expect(logged).toEqual([
      { level: "info", message: "observability background jobs not started: Enterprise edition not installed" },
    ])
  })

  it("retries a broken install with capped backoff until the module loads", async () => {
    const clock = fakeClock()
    const { source, start } = jobs()
    const failures = 5
    let loads = 0
    const result = await startObservabilityBackgroundJobs({
      load: () => {
        loads += 1
        return loads <= failures ? Promise.reject(brokenError()) : Promise.resolve(source)
      },
      schedule: clock.schedule,
      cancel: clock.cancel,
      shutdown: shutdownSignal(),
    })
    expect(result).toBe("retrying")
    const delays: number[] = []
    while (clock.pending.length > 0) {
      delays.push(clock.pending[0]?.delayMs ?? -1)
      await clock.fireNext()
    }
    expect(delays).toEqual([30_000, 60_000, 120_000, 240_000, 300_000])
    expect(start).toHaveBeenCalledTimes(1)
    expect(logged.filter((entry) => entry.level === "error")).toHaveLength(failures)
  })

  it("stops retrying once a retry sees the edition-absent refusal", async () => {
    const clock = fakeClock()
    let loads = 0
    await startObservabilityBackgroundJobs({
      load: () => {
        loads += 1
        return Promise.reject(loads === 1 ? brokenError() : absentError())
      },
      schedule: clock.schedule,
      shutdown: shutdownSignal(),
    })
    await clock.fireNext()
    expect(loads).toBe(2)
    expect(clock.pending).toEqual([])
  })

  it("caps the backoff at five minutes", () => {
    expect(nextObservabilityRetryDelay(null)).toBe(OBSERVABILITY_JOBS_INITIAL_RETRY_MS)
    expect(nextObservabilityRetryDelay(OBSERVABILITY_JOBS_MAX_RETRY_MS)).toBe(OBSERVABILITY_JOBS_MAX_RETRY_MS)
  })
})

describe("console shutdown", () => {
  it("stops the started background jobs on the shutdown event", async () => {
    const { source, stop } = jobs()
    const signal = shutdownSignal()
    await startObservabilityBackgroundJobs({ load: async () => source, shutdown: signal })
    signal.emit(CONSOLE_SHUTDOWN_EVENT)
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it("cancels a pending retry on the shutdown event and never starts afterwards", async () => {
    const clock = fakeClock()
    const { source, start } = jobs()
    const signal = shutdownSignal()
    let loads = 0
    await startObservabilityBackgroundJobs({
      load: () => {
        loads += 1
        return loads === 1 ? Promise.reject(brokenError()) : Promise.resolve(source)
      },
      schedule: clock.schedule,
      cancel: clock.cancel,
      shutdown: signal,
    })
    const pendingTimer = clock.pending[0]?.timer
    signal.emit(CONSOLE_SHUTDOWN_EVENT)
    expect(pendingTimer).toBeDefined()
    expect(clock.cancelled).toEqual(pendingTimer ? [pendingTimer] : [])
    await clock.fireNext()
    expect(start).not.toHaveBeenCalled()
  })

  it("is what startup runs, so Community never schedules the alert evaluator", () => {
    const source = readFileSync(join(import.meta.dir, "startup-tasks.ts"), "utf8")
    expect(source).toContain("void startObservabilityBackgroundJobs()")
    expect(source).not.toContain("alert-scheduler")
    expect(source).not.toContain("startAlertScheduler")
  })
})
