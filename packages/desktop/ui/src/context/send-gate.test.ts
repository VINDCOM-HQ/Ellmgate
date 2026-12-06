import { describe, expect, test } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import { CONFIG_PENDING_RELEASE_MS, createSendGate, sendBlockReason } from "./send-gate"

describe("sendBlockReason", () => {
  test("blocks until the deployment configuration has loaded once", () => {
    expect(sendBlockReason({ firstLoaded: false, pending: false })).toBe("config_loading")
    expect(sendBlockReason({ firstLoaded: false, pending: true })).toBe("config_loading")
  })

  test("blocks after the engine reports config_pending", () => {
    expect(sendBlockReason({ firstLoaded: true, pending: true })).toBe("config_pending")
  })

  test("allows sending once configuration has loaded", () => {
    expect(sendBlockReason({ firstLoaded: true, pending: false })).toBeUndefined()
  })
})

type Scheduled = { run: () => void; ms: number; cancelled: boolean }

function setup(initial: { loaded?: boolean; directory?: string } = {}) {
  return createRoot((dispose) => {
    const [loaded, setLoaded] = createSignal(initial.loaded ?? false)
    const [directory, setDirectory] = createSignal(initial.directory ?? "/a")
    const reloads: string[] = []
    const scheduled: Scheduled[] = []
    const gate = createSendGate({
      directory,
      loaded,
      reload: () => reloads.push(directory()),
      schedule: (run, ms) => {
        const entry: Scheduled = { run, ms, cancelled: false }
        scheduled.push(entry)
        return () => {
          entry.cancelled = true
        }
      },
    })
    const fire = () => scheduled.filter((entry) => !entry.cancelled).forEach((entry) => entry.run())
    return { gate, setLoaded, setDirectory, reloads, scheduled, fire, dispose }
  })
}

describe("createSendGate", () => {
  test("blocks until the first load completes, then allows", () => {
    const h = setup()
    expect(h.gate.blocked()).toBe("config_loading")
    h.setLoaded(true)
    expect(h.gate.blocked()).toBeUndefined()
    h.dispose()
  })

  test("does not flicker back to loading on later reloads", () => {
    const h = setup({ loaded: true })
    h.setLoaded(false)
    expect(h.gate.blocked()).toBeUndefined()
    h.setLoaded(true)
    expect(h.gate.blocked()).toBeUndefined()
    h.dispose()
  })

  test("config_pending triggers a directory reload and clears when that reload completes", () => {
    const h = setup({ loaded: true })
    h.gate.markPending()
    expect(h.gate.blocked()).toBe("config_pending")
    expect(h.reloads).toEqual(["/a"])
    h.setLoaded(false)
    expect(h.gate.blocked()).toBe("config_pending")
    h.setLoaded(true)
    expect(h.gate.blocked()).toBeUndefined()
    h.dispose()
  })

  test("a failed reload still completes the transition and releases the gate", () => {
    const h = setup({ loaded: true })
    h.gate.markPending()
    h.setLoaded(false)
    h.setLoaded(true)
    expect(h.gate.blocked()).toBeUndefined()
    h.dispose()
  })

  test("a refusal handled after an earlier reload finished still releases through its own reload", () => {
    const h = setup({ loaded: true })
    h.setLoaded(false)
    h.setLoaded(true)
    h.gate.markPending()
    expect(h.gate.blocked()).toBe("config_pending")
    expect(h.reloads).toEqual(["/a"])
    h.setLoaded(false)
    h.setLoaded(true)
    expect(h.gate.blocked()).toBeUndefined()
    h.dispose()
  })

  test("a reload already in flight when config_pending arrives does not release the gate", () => {
    const h = setup({ loaded: true })
    h.setLoaded(false)
    h.gate.markPending()
    h.setLoaded(true)
    expect(h.gate.blocked()).toBe("config_pending")
    h.setLoaded(false)
    h.setLoaded(true)
    expect(h.gate.blocked()).toBeUndefined()
    h.dispose()
  })

  test("the timeout still releases when only the in-flight reload completes", () => {
    const h = setup({ loaded: true })
    h.setLoaded(false)
    h.gate.markPending()
    h.setLoaded(true)
    expect(h.gate.blocked()).toBe("config_pending")
    h.fire()
    expect(h.gate.blocked()).toBeUndefined()
    h.dispose()
  })

  test("a repeated config_pending keeps a single live timer", () => {
    const h = setup({ loaded: true })
    h.gate.markPending()
    h.gate.markPending()
    expect(h.scheduled.filter((entry) => !entry.cancelled)).toHaveLength(1)
    h.dispose()
  })

  test("releases after a bounded timeout when no reload ever completes", () => {
    const h = setup({ loaded: true })
    h.gate.markPending()
    const live = h.scheduled.filter((entry) => !entry.cancelled)
    expect(live).toHaveLength(1)
    expect(live[0]?.ms).toBe(CONFIG_PENDING_RELEASE_MS)
    h.fire()
    expect(h.gate.blocked()).toBeUndefined()
    h.dispose()
  })

  test("a completed reload cancels the pending timeout", () => {
    const h = setup({ loaded: true })
    h.gate.markPending()
    h.setLoaded(false)
    h.setLoaded(true)
    expect(h.scheduled.every((entry) => entry.cancelled)).toBe(true)
    h.dispose()
  })

  test("switching directory resets the pending state and the first-load latch", () => {
    const h = setup({ loaded: true })
    h.gate.markPending()
    h.setLoaded(false)
    h.setDirectory("/b")
    expect(h.gate.blocked()).toBe("config_loading")
    expect(h.scheduled.every((entry) => entry.cancelled)).toBe(true)
    h.setLoaded(true)
    expect(h.gate.blocked()).toBeUndefined()
    h.dispose()
  })

  test("switching to an already loaded directory is not blocked", () => {
    const h = setup({ loaded: true })
    h.gate.markPending()
    h.setDirectory("/b")
    expect(h.gate.blocked()).toBeUndefined()
    h.dispose()
  })
})
