import { describe, expect, it } from "bun:test"
import { SESSION_KEY_MAX_LENGTH, normaliseSessionLookupKey } from "./session-lookup"

describe("session lookup input", () => {
  it("treats an absent key as no search rather than an error", () => {
    for (const empty of [null, undefined, "", "   "]) {
      const result = normaliseSessionLookupKey(empty)
      expect(result.ok).toBe(true)
      expect(result.ok && result.value).toBe(null)
    }
  })

  it("accepts a real session key shape", () => {
    const result = normaliseSessionLookupKey(" 1d19a8c5-6f13-4914-8db1-6bc21095f88c ")
    expect(result.ok).toBe(true)
    expect(result.ok && result.value).toBe("1d19a8c5-6f13-4914-8db1-6bc21095f88c")
  })

  for (const allowed of ["abc", "a.b", "a_b", "a:b", "a-b", "Session.1:2_3-4"]) {
    it(`accepts ${JSON.stringify(allowed)}`, () => {
      expect(normaliseSessionLookupKey(allowed).ok).toBe(true)
    })
  }

  for (const rejected of ["a b", "a/b", "a?b=1", "a&tenantId=x", "../secret", "a%00", "<script>"]) {
    it(`rejects ${JSON.stringify(rejected)} rather than forwarding it to Courier`, () => {
      const result = normaliseSessionLookupKey(rejected)
      expect(result.ok).toBe(false)
    })
  }

  it("rejects an over-long key instead of sending it", () => {
    const result = normaliseSessionLookupKey("a".repeat(SESSION_KEY_MAX_LENGTH + 1))
    expect(result.ok).toBe(false)
  })

  it("accepts a key exactly at the length limit", () => {
    expect(normaliseSessionLookupKey("a".repeat(SESSION_KEY_MAX_LENGTH)).ok).toBe(true)
  })

  it("cannot smuggle a tenant override through the key", () => {
    for (const attempt of ["abc&tenantId=00000000-0000-4000-8000-000000000000", "abc?tenantId=other"]) {
      expect(`${attempt}:${normaliseSessionLookupKey(attempt).ok}`).toBe(`${attempt}:false`)
    }
  })
})
