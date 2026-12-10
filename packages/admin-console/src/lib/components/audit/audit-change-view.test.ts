import { describe, expect, it } from "bun:test"
import { auditChangeOf, changedFieldsText } from "./audit-change-view"

describe("auditChangeOf", () => {
  it("reads the change record of a console change", () => {
    const change = auditChangeOf({ method: "PATCH", change: { v: 1, fields: ["enabled", "apiKey"], masked: ["apiKey"] } })
    expect(change?.fields).toEqual(["enabled", "apiKey"])
    expect(change?.masked.has("apiKey")).toBe(true)
    expect(change?.valuesRecorded).toBe(false)
  })

  it("marks rows whose values were recorded by the Enterprise history", () => {
    const change = auditChangeOf({ change: { v: 1, fields: [], masked: [], valuesDigest: "a".repeat(64) } })
    expect(change?.valuesRecorded).toBe(true)
  })

  it("ignores rows without a well-formed change record", () => {
    expect(auditChangeOf(null)).toBeNull()
    expect(auditChangeOf({ before: { a: 1 } })).toBeNull()
    expect(auditChangeOf({ change: { v: 2, fields: [], masked: [] } })).toBeNull()
  })
})

describe("changedFieldsText", () => {
  it("lists a few field names and counts the rest", () => {
    const fields = ["a", "b", "c", "d", "e", "f", "g", "h"]
    expect(changedFieldsText({ fields, masked: new Set(), valuesRecorded: false, restoreOf: null })).toBe(
      "Changed: a, b, c, d, e, f and 2 more",
    )
    expect(changedFieldsText({ fields: [], masked: new Set(), valuesRecorded: false, restoreOf: null })).toBe(
      "No stored field changed",
    )
  })
})
