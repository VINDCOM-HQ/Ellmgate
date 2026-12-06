import { describe, it, expect, beforeEach, afterAll, mock } from "bun:test"
import {
  authCodeFor,
  codeExchange,
  harness,
  invoke,
  resetHarness,
  installTokenMocks,
  loadTokenRoute,
} from "./token.test-fixture"

await installTokenMocks(mock)
await loadTokenRoute()

afterAll(() => {
  mock.restore()
})

describe("POST /api/oidc/token, authorization code", () => {
  beforeEach(() => {
    resetHarness()
    harness.authCode = authCodeFor()
  })

  it("issues a separate access token and ID token, never the ID token as the access token", async () => {
    const res = await invoke(codeExchange())
    expect(res.status).toBe(200)
    expect(res.headers.get("cache-control")).toBe("no-store")
    expect(await res.json()).toEqual({
      access_token: "access.jwt.token",
      token_type: "Bearer",
      expires_in: 900,
      refresh_token: "opaque-refresh-token",
      scope: "openid profile email groups",
      id_token: "id.jwt.token",
    })
    expect(harness.accessCalls).toHaveLength(1)
    expect(harness.idCalls).toHaveLength(1)
  })

  it("carries the login time, nonce and credential version into the tokens", async () => {
    const authTime = Math.floor(Date.now() / 1000) - 300
    harness.authCode = authCodeFor({ authTime, nonce: "n0nce", credentialVersion: 4 })
    harness.credentialStates.set("tenant:user-uuid", { credentialVersion: 4, tokensValidAfter: null, enabled: true })
    expect((await invoke(codeExchange())).status).toBe(200)
    expect(harness.accessCalls[0]).toMatchObject({ authTime, credentialVersion: 4, clientId: "ellmgate-tui" })
    expect(harness.idCalls[0]).toMatchObject({ authTime, nonce: "n0nce", clientId: "ellmgate-tui" })
    expect(harness.storedRefresh[0]).toMatchObject({ authTime, credentialVersion: 4 })
    expect(harness.storedRefresh[0]).not.toHaveProperty("nonce")
    expect(harness.signInRecords[0]).toMatchObject({ tenantId: "tenant", subject: "user-uuid", credentialVersion: 4 })
  })

  it("issues no ID token when the openid scope was not requested", async () => {
    harness.authCode = authCodeFor({ scope: "email" })
    const body = await (await invoke(codeExchange())).json()
    expect(body.scope).toBe("email")
    expect(body).not.toHaveProperty("id_token")
    expect(harness.idCalls).toEqual([])
  })

  it("refuses a code without an authentication time, a bad verifier or any redirect address", async () => {
    harness.authCode = authCodeFor({ authTime: undefined })
    expect(await (await invoke(codeExchange())).json()).toEqual({ error: "invalid_grant" })
    harness.authCode = authCodeFor()
    harness.pkceValid = false
    expect(await (await invoke(codeExchange())).json()).toEqual({ error: "invalid_grant" })
    harness.pkceValid = true
    harness.authCode = authCodeFor()
    const withRedirect = await invoke(codeExchange({ redirect_uri: "http://127.0.0.1:19285/auth/callback" }))
    expect(await withRedirect.json()).toEqual({ error: "invalid_request" })
    expect(harness.accessCalls).toEqual([])
  })

  it("refuses a verifier that is not RFC 7636 shaped before consuming the code", async () => {
    for (const verifier of ["short", "x".repeat(129), `${"a".repeat(42)} `]) {
      const res = await invoke(codeExchange({ code_verifier: verifier }))
      expect(await res.json()).toEqual({ error: "invalid_request" })
    }
    expect(harness.accessCalls).toEqual([])
  })

  it("refuses a code that was already used and runs the replay response for it", async () => {
    harness.authCode = null
    const res = await invoke(codeExchange())
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: "invalid_grant" })
    expect(harness.accessCalls).toEqual([])
    expect(harness.replayChecks).toEqual(["code"])
  })

  it("refuses a code minted before a credential change and records nothing", async () => {
    harness.authCode = authCodeFor({ credentialVersion: 3 })
    harness.credentialStates.set("tenant:user-uuid", { credentialVersion: 4, tokensValidAfter: null, enabled: true })
    const res = await invoke(codeExchange())
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: "invalid_grant" })
    expect(harness.accessCalls).toEqual([])
    expect(harness.signInRecords).toEqual([])
    expect(harness.auditCalls.map((call) => call.details.reason)).toEqual(["code_credentials_revoked"])
  })

  it("refuses a code for a disabled user", async () => {
    harness.credentialStates.set("tenant:user-uuid", { credentialVersion: 0, tokensValidAfter: null, enabled: false })
    expect((await invoke(codeExchange())).status).toBe(400)
    expect(harness.accessCalls).toEqual([])
  })

  it("rejects a request with missing fields as invalid_request", async () => {
    const res = await invoke(codeExchange({ code_verifier: "" }))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: "invalid_request" })
  })
})
