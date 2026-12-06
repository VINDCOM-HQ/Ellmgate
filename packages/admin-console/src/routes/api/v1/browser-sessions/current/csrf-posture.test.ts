import { describe, expect, it } from "bun:test"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"

describe("DELETE /api/v1/browser-sessions/current CSRF posture", () => {
  it("is exempt from the session CSRF token because sign-out is guarded by the allowed-origin check instead of the session token", () => {
    expect(requiresCsrfCheck("/api/v1/browser-sessions/current", "DELETE")).toBe(false)
  })
})
