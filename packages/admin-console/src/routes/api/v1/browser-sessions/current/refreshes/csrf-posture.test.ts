import { describe, expect, it } from "bun:test"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"

describe("POST /api/v1/browser-sessions/current/refreshes CSRF posture", () => {
  it("is exempt from the session CSRF token because session refresh is guarded by the allowed-origin check instead of the session token", () => {
    expect(requiresCsrfCheck("/api/v1/browser-sessions/current/refreshes", "POST")).toBe(false)
  })
})
