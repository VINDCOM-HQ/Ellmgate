import { describe, it, expect, beforeEach, afterAll, mock } from "bun:test"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"
import {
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

describe("POST /api/oidc/token, refresh token", () => {
  beforeEach(() => {
    resetHarness()
    harness.refreshGrant = refreshGrantFor()
  })

  it("checks a refresh token it cannot find for replay and answers invalid_grant", async () => {
    harness.refreshGrant = null
    const res = await invoke(refreshRequest({ refresh_token: "already-rotated" }))
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: "invalid_grant" })
    expect(harness.refreshReplayChecks).toEqual(["already-rotated"])
    expect(harness.accessCalls).toEqual([])
  })

  it("never carries the owner group from a refresh grant into the tokens of a non-owner", async () => {
    harness.refreshGrant = refreshGrantFor({ groups: [ReservedGroups.LOCAL_ADMIN_GROUP, "LOCAL_ADMIN_GROUP", "eng"] })
    const res = await invoke(refreshRequest())
    expect(res.status).toBe(200)
    expect(harness.accessCalls[0]).toMatchObject({ groups: ["eng"] })
    expect(harness.storedRefresh[0]).toMatchObject({ groups: ["eng"] })
  })

  it("gives the owner the owner group from the owner flag on refresh", async () => {
    harness.principalIsOwner = true
    harness.refreshGrant = refreshGrantFor({ groups: [] })
    const res = await invoke(refreshRequest())
    expect(res.status).toBe(200)
    expect(harness.accessCalls[0]).toMatchObject({ groups: [ReservedGroups.LOCAL_ADMIN_GROUP] })
    expect(harness.storedRefresh[0]).toMatchObject({ groups: [ReservedGroups.LOCAL_ADMIN_GROUP] })
  })

  it("never runs the replay check for a refresh token it rotates normally", async () => {
    await invoke(refreshRequest())
    expect(harness.refreshReplayChecks).toEqual([])
  })

  it("refuses a disabled, suspended or deleted account with access_denied and a typed reason", async () => {
    harness.accountStanding = "refused"
    const res = await invoke(refreshRequest())
    expect(res.status).toBe(400)
    expect(res.headers.get("cache-control")).toBe("no-store")
    expect(await res.json()).toEqual({
      error: "access_denied",
      error_description: "The account is disabled, suspended or deleted.",
      reason: "account_refused",
    })
    expect(harness.standingCalls).toEqual([{ tenantId: "tenant", userId: "user-uuid" }])
    expect(harness.accessCalls).toEqual([])
    expect(harness.auditCalls.map((call) => call.details.reason)).toEqual(["refresh_account_refused"])
  })

  it("refuses a refresh while the user must set a new password, with its own reason", async () => {
    harness.accountStanding = "password_change_required"
    const res = await invoke(refreshRequest())
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: "access_denied", reason: "password_change_required" })
    expect(harness.storedRefresh).toEqual([])
  })

  it("keeps a bare invalid_grant for an expired, consumed or foreign refresh token", async () => {
    harness.refreshGrant = null
    expect(await (await invoke(refreshRequest())).json()).toEqual({ error: "invalid_grant" })
    harness.refreshGrant = refreshGrantFor({ clientId: "ellmgate-desktop" })
    expect(await (await invoke(refreshRequest())).json()).toEqual({ error: "invalid_grant" })
    expect(harness.standingCalls).toEqual([])
  })

  it("keeps the original login time and scope and issues a fresh ID token without a nonce", async () => {
    const authTime = Math.floor(Date.now() / 1000) - 600
    harness.refreshGrant = refreshGrantFor({ authTime, scope: "openid email" })
    const body = await (await invoke(refreshRequest())).json()
    expect(body.scope).toBe("openid email")
    expect(harness.accessCalls[0]).toMatchObject({ authTime, scope: "openid email" })
    expect(harness.idCalls[0]?.nonce).toBeUndefined()
    expect(harness.storedRefresh[0]).toMatchObject({ authTime, scope: "openid email" })
    expect(harness.signInRecords).toEqual([])
  })

  it("refuses a refresh grant that carries no authentication time", async () => {
    harness.refreshGrant = refreshGrantFor({ authTime: undefined })
    expect(await (await invoke(refreshRequest())).json()).toEqual({ error: "invalid_grant" })
  })

  it("refuses a refresh token from before a credential change and accepts the current version", async () => {
    harness.credentialStates.set("tenant:user-uuid", {
      credentialVersion: 4,
      tokensValidAfter: new Date(),
      enabled: true,
    })
    harness.refreshGrant = refreshGrantFor({ credentialVersion: 3 })
    expect((await invoke(refreshRequest())).status).toBe(400)
    expect(harness.auditCalls.map((call) => call.details.reason)).toEqual(["refresh_credentials_revoked"])
    harness.refreshGrant = refreshGrantFor({ credentialVersion: 4 })
    expect((await invoke(refreshRequest())).status).toBe(200)
    expect(harness.accessCalls[0]?.credentialVersion).toBe(4)
    expect(harness.storedRefresh[0]?.credentialVersion).toBe(4)
  })

  it("judges an unversioned refresh grant by when it was issued", async () => {
    const epoch = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000)
    harness.credentialStates.set("tenant:user-uuid", { credentialVersion: 0, tokensValidAfter: epoch, enabled: true })
    harness.refreshGrant = refreshGrantFor({ issuedAt: epoch.getTime() - 1 })
    expect((await invoke(refreshRequest())).status).toBe(400)
    harness.refreshGrant = refreshGrantFor({ issuedAt: epoch.getTime() })
    expect((await invoke(refreshRequest())).status).toBe(200)
  })
})
