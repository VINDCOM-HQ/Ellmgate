import { describe, it, expect } from "bun:test"
import { isBreakGlassActive, runWithBreakGlass } from "./rls-break-glass"

describe("rls break-glass scope", () => {
  it("is inactive outside any scope", () => {
    expect(isBreakGlassActive()).toBe(false)
  })

  it("reports active inside an armed scope and clears after", () => {
    runWithBreakGlass(true, () => {
      expect(isBreakGlassActive()).toBe(true)
    })
    expect(isBreakGlassActive()).toBe(false)
  })

  it("reports inactive inside a disarmed scope", () => {
    runWithBreakGlass(false, () => {
      expect(isBreakGlassActive()).toBe(false)
    })
  })

  it("propagates across async boundaries", async () => {
    await runWithBreakGlass(true, async () => {
      await Promise.resolve()
      expect(isBreakGlassActive()).toBe(true)
    })
    expect(isBreakGlassActive()).toBe(false)
  })

  it("returns the wrapped function result", () => {
    const result = runWithBreakGlass(true, () => 42)
    expect(result).toBe(42)
  })
})
