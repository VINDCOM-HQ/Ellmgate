import { describe, expect, it } from "bun:test"
import { latch } from "./latch"

describe("latch", () => {
  it("holds waiters until it is settled, then gives them the value", async () => {
    const gate = latch<string>()
    const seen: string[] = []
    const waiting = gate.ready.then((value) => seen.push(value))
    await Promise.resolve()
    expect(seen).toEqual([])
    gate.settle("configured")
    await waiting
    expect(seen).toEqual(["configured"])
  })

  it("answers a waiter that arrives after settling at once", async () => {
    const gate = latch<number>()
    gate.settle(1)
    expect(await gate.ready).toBe(1)
  })

  it("keeps the first value when settled twice", async () => {
    const gate = latch<number>()
    gate.settle(1)
    gate.settle(2)
    expect(await gate.ready).toBe(1)
  })
})
