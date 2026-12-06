import { describe, expect, it } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { INTEGRATION_KEY_USAGE_DEFAULT_DAYS, parseIntegrationKeyUsageDays } from "./integration-key-usage"

function issueText(run: () => unknown): string {
  try {
    run()
  } catch (error) {
    if (error instanceof ApiError) return `${error.status} ${error.code ?? ""} ${JSON.stringify(error.details ?? {})}`
    throw error
  }
  return "did not throw"
}

describe("integration key usage window", () => {
  it("uses a bounded default window", () => {
    expect(parseIntegrationKeyUsageDays(null)).toBe(INTEGRATION_KEY_USAGE_DEFAULT_DAYS)
  })

  it("accepts the supported boundary values", () => {
    expect(parseIntegrationKeyUsageDays("1")).toBe(1)
    expect(parseIntegrationKeyUsageDays("90")).toBe(90)
  })

  it("rejects unbounded, fractional, signed and malformed windows", () => {
    for (const value of ["0", "91", "1.5", "+1", "-1", "", "30days"]) {
      expect(issueText(() => parseIntegrationKeyUsageDays(value))).toMatch(
        '"path":"days","message":"Must be an integer between 1 and 90"',
      )
    }
  })
})
