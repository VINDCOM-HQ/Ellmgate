import { describe, expect, it } from "bun:test"
import { unavailableFromError } from "./market-intelligence-errors"

function refusal(code: string, message = "Any server text") {
  return { error: { code, message, status: 503 } }
}

describe("unavailableFromError", () => {
  it("reads market_intelligence_not_configured as not configured", () => {
    expect(unavailableFromError(refusal("market_intelligence_not_configured"))).toEqual({
      available: false,
      configured: false,
      enabled: false,
    })
  })

  it("reads market_intelligence_disabled as configured but not enabled", () => {
    expect(unavailableFromError(refusal("market_intelligence_disabled"))).toEqual({
      available: false,
      configured: true,
      enabled: false,
    })
  })

  it("ignores the message text and every other code", () => {
    expect(unavailableFromError(refusal("invalid_request", "Price Per Token MCP is not configured"))).toBeNull()
    expect(unavailableFromError(refusal("market_intelligence_ambiguous"))).toBeNull()
    expect(unavailableFromError({})).toBeNull()
  })
})
