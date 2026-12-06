import { afterEach, describe, expect, it } from "bun:test"
import { ProcessSingleton } from "./process-singleton"

const KEYS = ["test:pool", "test:other", "test:jobs"] as const

afterEach(() => {
  for (const key of KEYS) ProcessSingleton.forget(key)
})

async function freshModule(): Promise<typeof import("./process-singleton")> {
  return import(`./process-singleton.ts?reload=${crypto.randomUUID()}`)
}

describe("ProcessSingleton", () => {
  it("creates a value once and returns the same value on later calls", () => {
    let created = 0
    const first = ProcessSingleton.get("test:pool", () => ({ id: ++created }))
    const second = ProcessSingleton.get("test:pool", () => ({ id: ++created }))
    expect(second).toBe(first)
    expect(created).toBe(1)
  })

  it("keeps values for different keys apart", () => {
    const pool = ProcessSingleton.get("test:pool", () => "pool")
    const other = ProcessSingleton.get("test:other", () => "other")
    expect([pool, other]).toEqual(["pool", "other"])
  })

  it("shares values with a freshly loaded copy of the module, as a dev-server reload does", async () => {
    const original = ProcessSingleton.get("test:pool", () => ({ generation: 1 }))
    const reloaded = await freshModule()
    expect(reloaded.ProcessSingleton).not.toBe(ProcessSingleton)
    expect(reloaded.ProcessSingleton.get("test:pool", () => ({ generation: 2 }))).toBe(original)
  })

  it("lets a key be claimed once per process, across module reloads", async () => {
    expect(ProcessSingleton.claimOnce("test:jobs")).toBe(true)
    expect(ProcessSingleton.claimOnce("test:jobs")).toBe(false)
    expect((await freshModule()).ProcessSingleton.claimOnce("test:jobs")).toBe(false)
  })

  it("creates a new value after a key is forgotten", () => {
    const first = ProcessSingleton.get("test:pool", () => ({ generation: 1 }))
    ProcessSingleton.forget("test:pool")
    expect(ProcessSingleton.get("test:pool", () => ({ generation: 2 }))).not.toBe(first)
  })
})
