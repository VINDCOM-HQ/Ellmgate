import { describe, expect, it } from "bun:test"
import { ConsoleApiError } from "#lib/console-fetch.ts"
import { quotaLimitOf, quotaRefusalText } from "./assistant-quota"

const iso = (value: string) => `at ${value}`

function refusal(details: Record<string, unknown>, code = "quota_exceeded") {
  return new ConsoleApiError(429, "Usage limit reached", code, null, details)
}

describe("assistant quota refusal", () => {
  it("reads the limit from details and builds its own text", () => {
    const error = refusal({ limit: { name: "Monthly cap", kind: "tokens", blockedUntil: "2026-12-01T00:00:00Z" } })
    expect(quotaLimitOf(error)).toEqual({ name: "Monthly cap", kind: "tokens", blockedUntil: "2026-12-01T00:00:00Z" })
    expect(quotaRefusalText(error, iso)).toBe(
      'Token limit "Monthly cap" reached. It resets at at 2026-12-01T00:00:00Z.',
    )
  })

  it("describes a spend limit without a reset time", () => {
    const error = refusal({ limit: { name: "Spend", kind: "cost", blockedUntil: null } })
    expect(quotaRefusalText(error, iso)).toBe('Spend limit "Spend" reached.')
  })

  it("treats details that do not fit the DTO as absent and never echoes the server message", () => {
    const error = refusal({ limit: { name: "x", kind: "tokens", blockedUntil: null, extra: 1 } })
    expect(quotaLimitOf(error)).toBeNull()
    expect(quotaRefusalText(error, iso)).toBe("A usage limit has been reached.")
  })

  it("ignores other codes and other errors", () => {
    expect(quotaRefusalText(refusal({}, "rate_limited"), iso)).toBeNull()
    expect(quotaRefusalText(new Error("boom"), iso)).toBeNull()
  })
})
