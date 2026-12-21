import { describe, expect, it } from "bun:test"
import { harnessLockedReason, harnessPayload } from "./persona-save"

const HARNESS = { version: 1, workingRules: "Be brief." }
const AVAILABILITY = { apps: ["tui" as const] }

describe("harnessPayload", () => {
  it("sends a new persona's harness and availability only when set", () => {
    expect(harnessPayload({ editing: false, harnessLocked: false, harness: null, availability: null })).toEqual({})
    expect(harnessPayload({ editing: false, harnessLocked: false, harness: HARNESS, availability: AVAILABILITY })).toEqual({
      harness: HARNESS,
      availability: AVAILABILITY,
    })
  })

  it("always sends both on edit, so null clears them", () => {
    expect(harnessPayload({ editing: true, harnessLocked: false, harness: null, availability: null })).toEqual({
      harness: null,
      availability: null,
    })
  })

  it("never sends a harness for a persona named like a built-in", () => {
    expect(harnessPayload({ editing: true, harnessLocked: true, harness: HARNESS, availability: null })).toEqual({ availability: null })
  })
})

describe("harnessLockedReason", () => {
  it("explains why a kept former built-in cannot carry a harness, and how to change that", () => {
    expect(harnessLockedReason("code-review", true)).toContain("Keep it as a custom persona under a new name")
    expect(harnessLockedReason("reviewer", true)).toBeNull()
    expect(harnessLockedReason("code-review", false)).toBeNull()
  })
})
