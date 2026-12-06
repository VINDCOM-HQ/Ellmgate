import { describe, expect, it } from "bun:test"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"

describe("POST /api/v1/browser-sessions CSRF posture", () => {
  it("is exempt from the session CSRF token because sign-in runs before any session exists", () => {
    expect(requiresCsrfCheck("/api/v1/browser-sessions", "POST")).toBe(false)
  })

  it("keeps the session CSRF token on every other path in the family it does not name", () => {
    expect(requiresCsrfCheck("/api/v1/browser-sessions/other", "POST")).toBe(true)
    expect(requiresCsrfCheck("/api/v1/browser-sessionsx", "POST")).toBe(true)
  })
})
