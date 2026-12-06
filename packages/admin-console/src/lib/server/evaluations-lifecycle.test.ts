import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test"
import type { EvaluationsModule } from "@vindcom/platform-core/enterprise-contracts/evaluations"

const logged: Array<{ level: string; message: string }> = []

mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    error: (message: string) => logged.push({ level: "error", message }),
    warn: (message: string) => logged.push({ level: "warn", message }),
    info: (message: string) => logged.push({ level: "info", message }),
  },
}))

const { EnterpriseEditionRequired } = await import("#lib/server/enterprise/errors.ts")
const { EVALUATIONS_SPECIFIER } = await import("#lib/server/enterprise/loaders/evaluations.ts")
const { CONSOLE_SHUTDOWN_EVENT } = await import("#lib/server/enterprise-jobs-lifecycle.ts")
const { seedDefaultEvalSuitesIfInstalled, startEvaluationSchedulers, stopEvaluationSchedulers } = await import(
  "./evaluations-lifecycle"
)

type Timer = ReturnType<typeof setTimeout>

function schedulers() {
  const start = mock(() => undefined)
  const stop = mock(() => undefined)
  const source: Pick<EvaluationsModule, "backgroundJobs"> = { backgroundJobs: { start, stop } }
  return { source, start, stop }
}

function absentError() {
  return new EnterpriseEditionRequired({
    cause: Object.assign(new Error("Cannot find module"), {
      code: "ERR_MODULE_NOT_FOUND",
      specifier: EVALUATIONS_SPECIFIER,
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
  stopEvaluationSchedulers()
})

describe("startEvaluationSchedulers", () => {
  it("starts the Enterprise schedulers when the module is installed", async () => {
    const { source, start } = schedulers()
    expect(await startEvaluationSchedulers({ load: async () => source, shutdown: shutdownSignal() })).toBe("started")
    expect(start).toHaveBeenCalledTimes(1)
    expect(logged).toEqual([])
  })

  it("starts nothing, schedules no retry and logs once at info in Community", async () => {
    const clock = fakeClock()
    const result = await startEvaluationSchedulers({
      load: () => Promise.reject(absentError()),
      schedule: clock.schedule,
      shutdown: shutdownSignal(),
    })
    expect(result).toBe("edition_absent")
    expect(clock.pending).toEqual([])
    expect(logged).toEqual([
      { level: "info", message: "evaluation schedulers not started: Enterprise edition not installed" },
    ])
  })

  it("retries a broken install with backoff until the module loads", async () => {
    const clock = fakeClock()
    const { source, start } = schedulers()
    let loads = 0
    const result = await startEvaluationSchedulers({
      load: () => {
        loads += 1
        return loads <= 2 ? Promise.reject(brokenError()) : Promise.resolve(source)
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
    expect(delays).toEqual([30_000, 60_000])
    expect(start).toHaveBeenCalledTimes(1)
    expect(logged.filter((entry) => entry.level === "error")).toHaveLength(2)
  })

  it("stops the started schedulers on the console shutdown event", async () => {
    const { source, stop } = schedulers()
    const signal = shutdownSignal()
    await startEvaluationSchedulers({ load: async () => source, shutdown: signal })
    signal.emit(CONSOLE_SHUTDOWN_EVENT)
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it("cancels a pending retry on shutdown and never starts afterwards", async () => {
    const clock = fakeClock()
    const { source, start } = schedulers()
    const signal = shutdownSignal()
    let loads = 0
    await startEvaluationSchedulers({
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
    expect(clock.cancelled).toEqual(pendingTimer ? [pendingTimer] : [])
    await clock.fireNext()
    expect(start).not.toHaveBeenCalled()
  })
})

describe("seedDefaultEvalSuitesIfInstalled", () => {
  const seeding = (seeded: boolean) => async () => ({ seedDefaultSuites: async () => seeded })

  it("reports seeded and already seeded tenants when the module is installed", async () => {
    expect(await seedDefaultEvalSuitesIfInstalled("t", seeding(true))).toBe("seeded")
    expect(await seedDefaultEvalSuitesIfInstalled("t", seeding(false))).toBe("already_seeded")
  })

  it("skips quietly in Community", async () => {
    expect(await seedDefaultEvalSuitesIfInstalled("t", () => Promise.reject(absentError()))).toBe("edition_absent")
    expect(logged).toEqual([])
  })

  it("logs a broken install without failing tenant provisioning", async () => {
    expect(await seedDefaultEvalSuitesIfInstalled("t", () => Promise.reject(brokenError()))).toBe("unavailable")
    expect(logged.map((entry) => entry.level)).toEqual(["error"])
  })
})
