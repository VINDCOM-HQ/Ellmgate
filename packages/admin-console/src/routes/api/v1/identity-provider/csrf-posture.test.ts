import { describe, expect, it } from "bun:test"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"

describe("/api/v1/identity-provider CSRF posture", () => {
  it("checks the session CSRF token on every change, the WebUI client secret included", () => {
    expect(requiresCsrfCheck("/api/v1/identity-provider", "PATCH")).toBe(true)
    expect(requiresCsrfCheck("/api/v1/identity-provider", "DELETE")).toBe(true)
    expect(requiresCsrfCheck("/api/v1/identity-provider", "GET")).toBe(false)
  })
})
