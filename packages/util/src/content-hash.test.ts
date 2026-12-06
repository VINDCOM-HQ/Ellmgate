import { describe, expect, test } from "bun:test"
import { contentHash } from "./content-hash"

describe("contentHash", () => {
  test("is undefined for empty text", () => {
    expect(contentHash("")).toBeUndefined()
  })

  test("is the base-36 32-bit FNV-1a hash of the UTF-16 code units", () => {
    expect(contentHash("a")).toBe((0xe40c292c).toString(36))
    expect(contentHash("foobar")).toBe((0xbf9cf968).toString(36))
  })

  test("is deterministic and changes with the content", () => {
    expect(contentHash("same text")).toBe(contentHash("same text"))
    expect(contentHash("same text")).not.toBe(contentHash("same texT"))
  })
})
