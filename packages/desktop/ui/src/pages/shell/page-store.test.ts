import { describe, expect, test } from "bun:test"
import { withEntry } from "./page-store"

describe("withEntry", () => {
  test("adds a key to a missing record", () => {
    expect(withEntry(undefined, "a", 1)).toEqual({ a: 1 })
  })

  test("returns a new record and leaves the original untouched", () => {
    const original = { a: 1 }
    const next = withEntry(original, "b", 2)
    expect(next).toEqual({ a: 1, b: 2 })
    expect(original).toEqual({ a: 1 })
  })

  test("overwrites an existing key", () => {
    expect(withEntry({ a: 1 }, "a", 3)).toEqual({ a: 3 })
  })
})
