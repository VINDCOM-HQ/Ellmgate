import { beforeEach, describe, expect, it, mock } from "bun:test"

const logged: Array<{ level: string; message: string }> = []

mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    error: (message: string) => logged.push({ level: "error", message }),
    warn: (message: string) => logged.push({ level: "warn", message }),
    info: (message: string) => logged.push({ level: "info", message }),
  },
}))

const { CONSOLE_SHUTDOWN_EVENT, createEnterpriseJobsLifecycle } = await import("./enterprise-jobs-lifecycle")

type Jobs = { readonly start: () => void; readonly stop: () => void }
type Timer = ReturnType<typeof setTimeout>

function lifecycleOver(load: () => Promise<Jobs>) {
  return createEnterpriseJobsLifecycle<Jobs>({
    label: "test jobs",
    load,
    isAbsent: () => false,
    jobs: (source) => source,
  })
}

function countingSignal() {
  const listeners: Array<() => void> = []
  return {
    listeners,
    once: (event: string, listener: () => void) => {
      if (event === CONSOLE_SHUTDOWN_EVENT) listeners.push(listener)
    },
    emit: () => listeners.splice(0).forEach((listener) => listener()),
  }
}

function fakeClock() {
  const pending: Array<{ run: () => void; timer: Timer }> = []
  const schedule = (run: () => void): Timer => {
    const timer = setTimeout(() => undefined, 0)
    clearTimeout(timer)
    pending.push({ run, timer })
    return timer
  }
  const fireNext = async () => {
    pending.shift()?.run()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return { pending, schedule, fireNext }
}

beforeEach(() => {
  logged.length = 0
})

describe("createEnterpriseJobsLifecycle", () => {
  it("stops jobs that started partway when start throws, then retries", async () => {
    const clock = fakeClock()
    const stop = mock(() => undefined)
    const jobs: Jobs = {
      start: () => {
        throw new Error("second interval failed")
      },
      stop,
    }
    const lifecycle = lifecycleOver(async () => jobs)
    const result = await lifecycle.start({ schedule: clock.schedule, shutdown: countingSignal() })
    expect(result).toBe("retrying")
    expect(stop).toHaveBeenCalledTimes(1)
    lifecycle.stop()
  })

  it("still retries when the unwinding stop also throws", async () => {
    const clock = fakeClock()
    const jobs: Jobs = {
      start: () => {
        throw new Error("start failed")
      },
      stop: () => {
        throw new Error("stop failed")
      },
    }
    const lifecycle = lifecycleOver(async () => jobs)
    expect(await lifecycle.start({ schedule: clock.schedule, shutdown: countingSignal() })).toBe("retrying")
    expect(logged.map((entry) => entry.level)).toEqual(["warn", "error"])
    lifecycle.stop()
  })

  it("registers one shutdown listener per signal across restarts", async () => {
    const signal = countingSignal()
    const jobs: Jobs = { start: () => undefined, stop: mock(() => undefined) }
    const lifecycle = lifecycleOver(async () => jobs)
    await lifecycle.start({ shutdown: signal })
    await lifecycle.start({ shutdown: signal })
    await lifecycle.start({ shutdown: signal })
    expect(signal.listeners).toHaveLength(1)
    signal.emit()
    await lifecycle.start({ shutdown: signal })
    expect(signal.listeners).toHaveLength(1)
    lifecycle.stop()
  })

  it("resets state when stop throws, so a pending retry never starts jobs afterwards", async () => {
    const clock = fakeClock()
    const start = mock(() => undefined)
    let loads = 0
    const lifecycle = lifecycleOver(() => {
      loads += 1
      return loads === 1 ? Promise.reject(new Error("broken")) : Promise.resolve({ start, stop: () => undefined })
    })
    await lifecycle.start({
      schedule: clock.schedule,
      cancel: () => {
        throw new Error("cancel failed")
      },
      shutdown: countingSignal(),
    })
    expect(() => lifecycle.stop()).toThrow("cancel failed")
    await clock.fireNext()
    expect(start).not.toHaveBeenCalled()
  })

  it("resets state when a started job's stop throws", async () => {
    const start = mock(() => undefined)
    const lifecycle = lifecycleOver(async () => ({
      start,
      stop: () => {
        throw new Error("stop failed")
      },
    }))
    await lifecycle.start({ shutdown: countingSignal() })
    expect(() => lifecycle.stop()).toThrow("stop failed")
    expect(() => lifecycle.stop()).not.toThrow()
  })
})
