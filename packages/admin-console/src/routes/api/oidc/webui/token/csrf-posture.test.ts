import { describe, expect, it } from "bun:test"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"

describe("POST /api/oidc/webui/token CSRF posture", () => {
  it("is exempt from the session CSRF token because the WebUI sends no cookie and the route checks the WebUI origin itself", () => {
    expect(requiresCsrfCheck("/api/oidc/webui/token", "POST")).toBe(false)
  })
})
