import { describe, expect, it } from "bun:test"
import { parseJsonOrNull, valueAt } from "./json-path"

describe("valueAt", () => {
  const stored = { keybinds: { "layout:sidebar": "mod+shift+h" }, notifications: { agent: false } }

  it("walks nested keys, including keys containing dots", () => {
    expect(valueAt(stored, ["keybinds", "layout:sidebar"])).toBe("mod+shift+h")
    expect(valueAt(stored, ["notifications", "agent"])).toBe(false)
  })

  it("returns undefined for missing branches and non-objects", () => {
    expect(valueAt(stored, ["keybinds", "missing"])).toBeUndefined()
    expect(valueAt(stored, ["notifications", "agent", "deeper"])).toBeUndefined()
    expect(valueAt(null, ["a"])).toBeUndefined()
    expect(valueAt([1, 2], ["0"])).toBeUndefined()
  })

  it("ignores inherited properties", () => {
    expect(valueAt({}, ["toString"])).toBeUndefined()
  })
})

describe("parseJsonOrNull", () => {
  it("parses stored json and tolerates absent or broken values", () => {
    expect(parseJsonOrNull('{"a":1}')).toEqual({ a: 1 })
    expect(parseJsonOrNull(null)).toBeNull()
    expect(parseJsonOrNull("{oops")).toBeNull()
  })
})
