import { describe, it, expect, beforeEach, afterAll, mock } from "bun:test"
import {
  authCodeFor,
  codeExchange,
  harness,
  invoke,
  refreshGrantFor,
  refreshRequest,
  resetHarness,
  installTokenMocks,
  loadTokenRoute,
} from "./token.test-fixture"

await installTokenMocks(mock)
await loadTokenRoute()

afterAll(() => {
  mock.restore()
})

const GRANT_EVENT = "oidc.token_grant"
const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"

function grantAudits(): Array<Record<string, unknown>> {
  return harness.auditCalls.filter((call) => call.event === GRANT_EVENT).map((call) => call.details)
}

function expectNoSecrets(): void {
  const recorded = JSON.stringify(harness.auditCalls)
  for (const secret of ["access.jwt.token", "id.jwt.token", "opaque-refresh-token", VERIFIER, "\"code\"", "refresh\""]) {
    expect(recorded).not.toContain(secret)
  }
}

describe("POST /api/oidc/token, audit of successful grants", () => {
  beforeEach(() => {
    resetHarness()
    harness.authCode = authCodeFor()
    harness.refreshGrant = refreshGrantFor()
  })

  it("records an authorization code grant with the user, client and grant type only", async () => {
    const res = await invoke(codeExchange())
    expect(res.status).toBe(200)
    expect(grantAudits()).toEqual([
      {
        tenantId: "tenant",
        userId: "user-uuid",
        subjectSpace: "console",
        clientId: "ellmgate-tui",
        grantType: "authorization_code",
      },
    ])
    expectNoSecrets()
  })

  it("records each refresh token grant as a small row of the same shape", async () => {
    const res = await invoke(refreshRequest())
    expect(res.status).toBe(200)
    expect(grantAudits()).toEqual([
      {
        tenantId: "tenant",
        userId: "user-uuid",
        subjectSpace: "console",
        clientId: "ellmgate-tui",
        grantType: "refresh_token",
      },
    ])
    expectNoSecrets()
  })

  it("records no grant when the authorization code is refused", async () => {
    harness.pkceValid = false
    const res = await invoke(codeExchange())
    expect(res.status).toBe(400)
    expect(grantAudits()).toEqual([])
  })

  it("records no grant when the refresh token is unknown", async () => {
    harness.refreshGrant = null
    const res = await invoke(refreshRequest())
    expect(res.status).toBe(400)
    expect(grantAudits()).toEqual([])
  })

  it("records no grant for a refused account, only the failure", async () => {
    harness.accountStanding = "refused"
    const res = await invoke(refreshRequest())
    expect(res.status).toBe(400)
    expect(grantAudits()).toEqual([])
    expect(harness.auditCalls.map((call) => call.event)).toEqual(["auth_failure"])
  })

  it("records no grant for a client the request does not match", async () => {
    harness.refreshGrant = refreshGrantFor({ clientId: "ellmgate-desktop" })
    const res = await invoke(refreshRequest())
    expect(res.status).toBe(400)
    expect(grantAudits()).toEqual([])
  })
})
