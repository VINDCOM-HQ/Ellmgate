import { describe, expect, it } from "bun:test"
import { ErrorResponse, errorResponse } from "@vindcom/platform-core/http/error-body"
import {
  DEFAULT_RETRY_AFTER_SECONDS,
  HOUSE_CHALLENGE,
  REFUSED_TOKEN_CHALLENGE,
  houseErrorResponse,
  usesHouseErrors,
} from "./error-envelope-http"
import { signedRevocationResponse } from "./enrollment/user-key-http"

const REQUEST_ID = "0192f1c2-7a4e-7b1d-9c3a-5e6f7a8b9c0d"

async function envelope(response: Response): Promise<ErrorResponse> {
  return ErrorResponse.parse(await response.json())
}

describe("usesHouseErrors", () => {
  it("covers house API paths and leaves specification routes alone", () => {
    expect(usesHouseErrors("/api/v1/users")).toBe(true)
    expect(usesHouseErrors("/api/v1/browser-sessions")).toBe(true)
    expect(usesHouseErrors("/api/oidc/jwks")).toBe(true)
    expect(usesHouseErrors("/api/oidc/token")).toBe(false)
    expect(usesHouseErrors("/api/oidc/authorize-challenge")).toBe(false)
    expect(usesHouseErrors("/api/oidc/webui/token")).toBe(false)
    expect(usesHouseErrors("/settings")).toBe(false)
  })

  it("covers the service-to-service routes under /internal", () => {
    expect(usesHouseErrors("/internal/v1/gateway/license")).toBe(true)
    expect(usesHouseErrors("/internal/v1/extension-service/status")).toBe(true)
    expect(usesHouseErrors("/internal/v1/gateway/no-such-route")).toBe(true)
    expect(usesHouseErrors("/internals")).toBe(false)
  })
})

describe("houseErrorResponse", () => {
  it("rewrites a framework 404 into the house envelope with the request id", async () => {
    const original = new Response(JSON.stringify({ message: "Not Found" }), {
      status: 404,
      headers: { "content-type": "application/json", "x-request-id": REQUEST_ID },
    })
    const rewritten = await houseErrorResponse("/api/v1/missing", original, REQUEST_ID)
    expect(rewritten.status).toBe(404)
    expect(rewritten.headers.get("x-ellmgate-error-code")).toBe("not_found")
    expect(rewritten.headers.get("x-request-id")).toBe(REQUEST_ID)
    expect(rewritten.headers.get("cache-control")).toBe("no-store")
    expect(await envelope(rewritten)).toEqual({
      error: { code: "not_found", message: "Not found", status: 404, requestId: REQUEST_ID },
    })
  })

  it("rewrites a plain-text rejection without echoing its text", async () => {
    const original = new Response("Payload Too Large: /srv/app", { status: 413 })
    const rewritten = await houseErrorResponse("/api/v1/config-packs/imports", original, undefined)
    const body = await envelope(rewritten)
    expect(body.error.code).toBe("payload_too_large")
    expect(JSON.stringify(body)).not.toContain("/srv/app")
  })

  it("adds the request id to an envelope that lacks one and keeps everything else", async () => {
    const original = errorResponse({ status: 409, code: "session_busy", message: "Busy", details: { a: 1 } })
    const rewritten = await houseErrorResponse("/api/v1/sessions", original, REQUEST_ID)
    expect(await envelope(rewritten)).toEqual({
      error: { code: "session_busy", message: "Busy", status: 409, details: { a: 1 }, requestId: REQUEST_ID },
    })
  })

  it("returns an envelope untouched when it already carries a request id or there is none to add", async () => {
    const tagged = errorResponse({ status: 400, requestId: "rq_1" })
    expect(await houseErrorResponse("/api/v1/x", tagged, REQUEST_ID)).toBe(tagged)
    const untagged = errorResponse({ status: 400 })
    expect(await houseErrorResponse("/api/v1/x", untagged, undefined)).toBe(untagged)
  })

  it("challenges a refused presented token with error=invalid_token and a bare request without it", async () => {
    const refused = await houseErrorResponse("/api/v1/users", errorResponse({ status: 401 }), REQUEST_ID, true)
    expect(refused.headers.get("www-authenticate")).toBe(REFUSED_TOKEN_CHALLENGE)
    const bare = await houseErrorResponse("/api/v1/users", errorResponse({ status: 401 }), REQUEST_ID, false)
    expect(bare.headers.get("www-authenticate")).toBe(HOUSE_CHALLENGE)
    const kept = await houseErrorResponse(
      "/api/v1/device/bot-host/turn-config",
      errorResponse(
        { status: 401, code: "invalid_token" },
        { "www-authenticate": 'DPoP error="invalid_token", algs="EdDSA"' },
      ),
      REQUEST_ID,
      true,
    )
    expect(kept.headers.get("www-authenticate")).toBe('DPoP error="invalid_token", algs="EdDSA"')
  })

  it("challenges every 401 that has no challenge and keeps one a route set", async () => {
    const bare = await houseErrorResponse("/api/v1/users", errorResponse({ status: 401 }), REQUEST_ID)
    expect(bare.headers.get("www-authenticate")).toBe(HOUSE_CHALLENGE)
    const framework = await houseErrorResponse(
      "/internal/v1/gateway/license",
      new Response("", { status: 401 }),
      undefined,
    )
    expect(framework.headers.get("www-authenticate")).toBe(HOUSE_CHALLENGE)
    const dpop = errorResponse(
      { status: 401, code: "invalid_token" },
      { "www-authenticate": 'DPoP error="invalid_token", algs="EdDSA"' },
    )
    const kept = await houseErrorResponse("/api/v1/device/bot-host/turn-config", dpop, undefined)
    expect(kept.headers.get("www-authenticate")).toBe('DPoP error="invalid_token", algs="EdDSA"')
  })

  it("adds a default Retry-After to a 429 or 503 that has none and keeps one a route set", async () => {
    for (const status of [429, 503]) {
      const bare = await houseErrorResponse("/api/v1/browser-sessions", errorResponse({ status }), undefined)
      expect(bare.headers.get("retry-after")).toBe(String(DEFAULT_RETRY_AFTER_SECONDS))
    }
    const timed = errorResponse({ status: 503, retryAfterSeconds: 30 })
    expect((await houseErrorResponse("/api/v1/advisor-config", timed, undefined)).headers.get("retry-after")).toBe("30")
    const conflict = await houseErrorResponse("/api/v1/x", errorResponse({ status: 409 }), undefined)
    expect(conflict.headers.get("retry-after")).toBeNull()
  })

  it("keeps a signed device revocation intact through the hook so the engine can verify it", async () => {
    const notice =
      '{"v":1,"code":"enrollment_revoked","enrollment":{"state":"revoked","enrollmentId":"e"},"revokedAt":"2027-01-15T07:00:00.000Z"}'
    const signed = signedRevocationResponse(notice, "header.signature")
    const passed = await houseErrorResponse("/api/v1/device/config", signed, REQUEST_ID)
    expect(passed.status).toBe(403)
    expect(passed.headers.get("x-ellmgate-error-code")).toBe("enrollment_revoked")
    expect(passed.headers.get("x-ellmgate-config-signature")).toBe("header.signature")
    const body = await envelope(passed)
    expect(body.error.code).toBe("enrollment_revoked")
    expect(body.error.requestId).toBe(REQUEST_ID)
    expect(body.error.details?.notice).toBe(notice)
  })

  it("leaves successes, specification routes and pages untouched", async () => {
    const ok = Response.json({ data: [] })
    expect(await houseErrorResponse("/api/v1/x", ok, REQUEST_ID)).toBe(ok)
    const oauth = Response.json({ error: "invalid_grant" }, { status: 400 })
    expect(await houseErrorResponse("/api/oidc/token", oauth, REQUEST_ID)).toBe(oauth)
    const page = new Response("<html></html>", { status: 404 })
    expect(await houseErrorResponse("/missing", page, REQUEST_ID)).toBe(page)
  })
})
