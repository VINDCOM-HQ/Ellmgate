import { describe, expect, it } from "bun:test"
import { canReadElevatedExecution, elevatedEffectiveRow } from "./elevated-effective-view"

const ENTRY = "a1000000-0000-4000-8000-000000000001"

describe("canReadElevatedExecution", () => {
  it("allows Manage security and View configuration only", () => {
    expect(canReadElevatedExecution({ manage_security: true })).toBe(true)
    expect(canReadElevatedExecution({ view_configuration: true })).toBe(true)
    expect(canReadElevatedExecution({ manage_models: true })).toBe(false)
    expect(canReadElevatedExecution(undefined)).toBe(false)
  })
})

describe("elevatedEffectiveRow", () => {
  it("asks for a person and a device first", () => {
    expect(elevatedEffectiveRow({ kind: "choose" }, [])).toEqual({
      badge: null,
      result: "Choose a person and a device",
      decidedBy: "Elevated execution page",
    })
  })

  it("shows the mode with the elevated execution page tones", () => {
    expect(elevatedEffectiveRow({ kind: "result", mode: "refuse", decidedBy: null }, [])).toEqual({
      badge: { label: "Refuse", variant: "red" },
      result: "Refuse",
      decidedBy: "Default: no entry matches",
    })
    expect(elevatedEffectiveRow({ kind: "result", mode: "approve", decidedBy: ENTRY }, [])?.badge).toEqual({
      label: "Allow with approval",
      variant: "amber",
    })
    expect(elevatedEffectiveRow({ kind: "result", mode: "allow", decidedBy: ENTRY }, [])?.badge).toEqual({
      label: "Allow",
      variant: "green",
    })
  })

  it("names the deciding entry by its note, else by a short id", () => {
    const decided = { kind: "result", mode: "allow", decidedBy: ENTRY } as const
    expect(elevatedEffectiveRow(decided, [{ id: ENTRY, note: "Build servers" }]).decidedBy).toBe(
      'Elevated execution entry "Build servers"',
    )
    expect(elevatedEffectiveRow(decided, [{ id: ENTRY, note: "" }]).decidedBy).toBe(
      "Elevated execution entry a1000000",
    )
    expect(elevatedEffectiveRow(decided, []).decidedBy).toBe("Elevated execution entry a1000000")
  })

  it("reports loading and failures without a badge", () => {
    expect(elevatedEffectiveRow({ kind: "loading" }, [])).toEqual({
      badge: null,
      result: "Checking…",
      decidedBy: "Elevated execution page",
    })
    expect(elevatedEffectiveRow({ kind: "failed", message: "Not found" }, [])).toEqual({
      badge: null,
      result: "Not found",
      decidedBy: "Elevated execution page",
    })
  })
})
