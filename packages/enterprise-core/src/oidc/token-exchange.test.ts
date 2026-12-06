import { afterEach, describe, expect, it, spyOn } from "bun:test"
import { TokenExchange } from "./token-exchange"
import { OidcTokenEndpoint } from "./token-endpoint"

const ENDPOINT = "https://console.example.com/api/oidc/token"

function respond(status: number, body: unknown): ReturnType<typeof spyOn> {
  return spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }),
  )
}

describe("TokenExchange.exchange", () => {
  let fetchSpy: ReturnType<typeof spyOn> | undefined

  afterEach(() => fetchSpy?.mockRestore())

  it("sends an RFC 8693 form with the ID token as the subject and returns the console access token", async () => {
    fetchSpy = respond(200, {
      access_token: "console.at.jwt",
      issued_token_type: TokenExchange.ACCESS_TOKEN_TYPE,
      token_type: "Bearer",
      expires_in: 900,
    })
    const before = Date.now()
    const issued = await TokenExchange.exchange({
      tokenEndpoint: ENDPOINT,
      clientId: "agent-app",
      subjectToken: "google.id.token",
    })
    expect(issued.accessToken).toBe("console.at.jwt")
    expect(issued.expiresAt).toBeGreaterThanOrEqual(before + 900_000)
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(ENDPOINT)
    expect(init.redirect).toBe("error")
    const form = new URLSearchParams(String(init.body))
    expect(Object.fromEntries(form)).toEqual({
      grant_type: TokenExchange.GRANT_TYPE,
      client_id: "agent-app",
      subject_token: "google.id.token",
      subject_token_type: TokenExchange.ID_TOKEN_TYPE,
      requested_token_type: TokenExchange.ACCESS_TOKEN_TYPE,
    })
  })

  it("refuses a reply that is not a bearer access token", async () => {
    fetchSpy = respond(200, {
      access_token: "x",
      issued_token_type: TokenExchange.ID_TOKEN_TYPE,
      token_type: "Bearer",
      expires_in: 900,
    })
    await expect(
      TokenExchange.exchange({ tokenEndpoint: ENDPOINT, clientId: "agent-app", subjectToken: "t" }),
    ).rejects.toBeInstanceOf(OidcTokenEndpoint.TokenResponseInvalid)
  })

  it("surfaces the RFC 6749 error code without the body text in the message", async () => {
    fetchSpy = respond(400, { error: "invalid_grant", error_description: "secret detail" })
    const outcome = await TokenExchange.exchange({
      tokenEndpoint: ENDPOINT,
      clientId: "agent-app",
      subjectToken: "t",
    }).catch((error: unknown) => error)
    expect(outcome).toBeInstanceOf(OidcTokenEndpoint.TokenEndpointRejected)
    expect((outcome as InstanceType<typeof OidcTokenEndpoint.TokenEndpointRejected>).error).toBe("invalid_grant")
    expect((outcome as Error).message).not.toContain("secret detail")
  })
})
