import { describe, expect, it } from "bun:test"
import { isTableMissing } from "#lib/server/api-utils.ts"

describe("isTableMissing", () => {
  it("detects missing column errors in drizzle query chain", () => {
    const error = {
      cause: {
        code: "42703",
        message: 'column "shadow_ai_discovery" does not exist',
      },
    }
    expect(isTableMissing(error)).toBe(true)
  })

  it("returns false for unrelated errors", () => {
    expect(isTableMissing(new Error("connection refused"))).toBe(false)
  })
})
