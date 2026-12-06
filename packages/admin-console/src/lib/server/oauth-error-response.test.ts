import { describe, expect, it } from "bun:test"
import { OAUTH_CLIENT_CHALLENGE, oauthErrorResponse } from "./oauth-error-response"

describe("oauthErrorResponse", () => {
  it("answers the RFC 6749 error body with no-store headers", async () => {
    const response = oauthErrorResponse("invalid_request")
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: "invalid_request" })
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(response.headers.get("pragma")).toBe("no-cache")
    expect(response.headers.get("www-authenticate")).toBeNull()
  })

  it("names the client authentication scheme on every 401", () => {
    const response = oauthErrorResponse("invalid_client", 401)
    expect(response.status).toBe(401)
    expect(response.headers.get("www-authenticate")).toBe(OAUTH_CLIENT_CHALLENGE)
  })

  it("carries Retry-After when one is given", () => {
    const response = oauthErrorResponse("temporarily_unavailable", 503, { retryAfterSeconds: 30 })
    expect(response.status).toBe(503)
    expect(response.headers.get("retry-after")).toBe("30")
    expect(response.headers.get("www-authenticate")).toBeNull()
  })
})
