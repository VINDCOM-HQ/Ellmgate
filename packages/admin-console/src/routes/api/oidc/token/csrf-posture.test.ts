import { describe, expect, it } from "bun:test"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import { CrossSiteRequestPolicy } from "#lib/server/cross-site-request-policy.ts"

describe("POST /api/oidc/token CSRF posture", () => {
  it("is a cookie-free OAuth endpoint: no double-submit token and no origin check, because no cookie authenticates it", () => {
    expect(requiresCsrfCheck("/api/oidc/token", "POST")).toBe(false)
    expect(CrossSiteRequestPolicy.isCookieFreeEndpoint("/api/oidc/token")).toBe(true)
  })
})
