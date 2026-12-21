import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomBytes, randomUUID } from "node:crypto"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"
import { FakeRedis } from "#lib/server/fake-redis.test-fixture.ts"

process.env.ENCRYPTION_KEY ??= randomBytes(32).toString("hex")
process.env.ADMIN_CONSOLE_URL ??= "http://localhost:5173"
process.env.GATEWAY_URL ??= "https://gateway.example.invalid"

const available = await scratchPostgresAvailable()
if (!available)
  console.warn(
    "[password change token revocation postgres] skipped: needs a local throwaway Postgres test DATABASE_URL",
  )

const redis = new FakeRedis()

mock.module("#lib/server/redis.ts", () => ({
  getCommandClient: async () => redis,
  getSubscriberClient: async () => null,
  initRedis: async () => {},
}))
mock.module("#lib/server/rate-limiters.ts", () => ({
  consumePasswordGrantAttempt: async () => true,
  consumeChangePasswordAttempt: async () => true,
  appSignInAttempt: async () => ({ allowed: true }),
}))
mock.module("#lib/server/rate-limiters-lockout.ts", () => ({
  AccountLockout: {
    isLocked: async () => false,
    recordFailure: async () => ({ locked: false, failures: 1 }),
    clearFailures: async () => {},
  },
}))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

type TokenResponse = { access_token: string; refresh_token: string }
type Member = { readonly id: string; readonly email: string; password: string }
type RouteHandler = (event: never) => Promise<Response>

let scratch: ScratchDatabase | undefined
let tokenRoute: RouteHandler
let challengeRoute: RouteHandler
let changePasswordRoute: RouteHandler
let requireAuth: typeof import("./auth").requireAuth
let LocalAdmin: typeof import("./local-admin").LocalAdmin
let storeRefreshToken: typeof import("./oidc-authz").storeRefreshToken
let pkceChallengeFromVerifier: typeof import("./oidc-authz").pkceChallengeFromVerifier
let SessionStore: typeof import("./session-store").SessionStore
let suspendUser: typeof import("./user-suspension").suspendUser
let restoreUser: typeof import("./user-suspension").restoreUser
let tenant = ""

function sql() {
  if (!scratch) throw new Error("scratch database missing")
  return scratch.sql
}

async function insertTenant(label: string): Promise<string> {
  const id = randomUUID()
  await sql()`
    INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
    VALUES (${id}, ${label}, ${`${label}-${id}`}, ${id}, ${id}, ${await testAuditSigningKeyEnc()})
  `
  return id
}

async function createMember(tenantId: string): Promise<Member> {
  const email = `${randomUUID()}@example.test`
  const password = `Initial-${randomBytes(9).toString("base64url")}`
  const identity = await LocalAdmin.createUser({ email, password, tenantId })
  await sql()`
    UPDATE "user" SET "must_change_password" = false, "temporary_password_expires_at" = NULL
    WHERE "id" = ${identity.userUuid}
  `
  return { id: identity.userUuid, email, password }
}

async function tokenCall(fields: Record<string, string>): Promise<Response> {
  const request = new Request("http://localhost:5173/api/oidc/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: "ellmgate-tui", ...fields }).toString(),
  })
  return tokenRoute({ request } as never)
}

async function challengeCode(member: Member): Promise<{ code: string; verifier: string }> {
  const verifier = randomBytes(32).toString("base64url")
  const challenge = new Request("http://localhost:5173/api/oidc/authorize-challenge", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: "ellmgate-tui",
      response_type: "code",
      scope: "openid email",
      code_challenge: pkceChallengeFromVerifier(verifier),
      code_challenge_method: "S256",
      username: member.email,
      password: member.password,
    }).toString(),
  })
  const challenged = await challengeRoute({ request: challenge } as never)
  expect(challenged.status).toBe(200)
  const { authorization_code: code } = (await challenged.json()) as { authorization_code: string }
  return { code, verifier }
}

async function signIn(member: Member): Promise<TokenResponse> {
  const { code, verifier } = await challengeCode(member)
  const res = await tokenCall({ grant_type: "authorization_code", code, code_verifier: verifier })
  expect(res.status).toBe(200)
  return (await res.json()) as TokenResponse
}

async function refresh(refreshToken: string): Promise<Response> {
  return tokenCall({ grant_type: "refresh_token", refresh_token: refreshToken })
}

async function authenticate(accessToken: string): Promise<{ status: number; code?: string; userId?: string }> {
  const request = new Request("http://localhost:5173/api/v1/device/config", {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  try {
    const context = await requireAuth(request)
    return { status: 200, userId: context.userId }
  } catch (error) {
    const refusal = error as { status?: number; code?: string }
    return { status: refusal.status ?? 500, code: refusal.code }
  }
}

async function changePassword(member: Member, accessToken: string): Promise<Response> {
  const newPassword = `Rotated-${randomBytes(12).toString("base64url")}`
  const request = new Request("http://localhost:5173/api/v1/me/password", {
    method: "PUT",
    headers: { "content-type": "application/json", authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ currentPassword: member.password, newPassword }),
  })
  const res = await changePasswordRoute({ request, cookies: {} } as never)
  member.password = newPassword
  return res
}

async function nextSecond(): Promise<void> {
  await Bun.sleep(1_100)
}

describe.skipIf(!available)("password change revokes local agent tokens (real Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("pw_token_revoke"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    LocalAdmin = (await import("./local-admin")).LocalAdmin
    requireAuth = (await import("./auth")).requireAuth
    storeRefreshToken = (await import("./oidc-authz")).storeRefreshToken
    pkceChallengeFromVerifier = (await import("./oidc-authz")).pkceChallengeFromVerifier
    SessionStore = (await import("./session-store")).SessionStore
    suspendUser = (await import("./user-suspension")).suspendUser
    restoreUser = (await import("./user-suspension")).restoreUser
    tokenRoute = (await import("../../routes/api/oidc/token/+server")).POST as unknown as RouteHandler
    challengeRoute = (await import("../../routes/api/oidc/authorize-challenge/+server")).POST as unknown as RouteHandler
    changePasswordRoute = (await import("../../routes/api/v1/me/password/+server")).PUT as unknown as RouteHandler
    tenant = await insertTenant("deployment")
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  test("old refresh and access tokens are refused, new ones work, and other users are unaffected", async () => {
    const member = await createMember(tenant)
    const bystander = await createMember(tenant)
    const memberBefore = await signIn(member)
    const bystanderTokens = await signIn(bystander)
    expect(await authenticate(memberBefore.access_token)).toMatchObject({ status: 200, userId: member.id })

    await nextSecond()
    const changed = await changePassword(member, memberBefore.access_token)
    expect(changed.status).toBe(200)

    const [row] = await sql()`SELECT "tokens_valid_after", "credential_version" FROM "user" WHERE "id" = ${member.id}`
    expect(row?.tokens_valid_after).toBeInstanceOf(Date)
    expect((row?.tokens_valid_after as Date).getMilliseconds()).toBe(0)
    expect(row?.credential_version).toBe(1)
    const [bystanderRow] = await sql()`
      SELECT "tokens_valid_after", "credential_version" FROM "user" WHERE "id" = ${bystander.id}
    `
    expect(bystanderRow?.tokens_valid_after).toBeNull()
    expect(bystanderRow?.credential_version).toBe(0)

    expect(await authenticate(memberBefore.access_token)).toMatchObject({
      status: 401,
      code: "reauthentication_required",
    })
    const staleRefresh = await refresh(memberBefore.refresh_token)
    expect(staleRefresh.status).toBe(400)
    expect(await staleRefresh.json()).toMatchObject({ error: "invalid_grant" })

    const memberAfter = await signIn(member)
    expect(await authenticate(memberAfter.access_token)).toMatchObject({ status: 200, userId: member.id })
    const rotated = await refresh(memberAfter.refresh_token)
    expect(rotated.status).toBe(200)

    expect(await authenticate(bystanderTokens.access_token)).toMatchObject({ status: 200, userId: bystander.id })
    expect((await refresh(bystanderTokens.refresh_token)).status).toBe(200)
  }, 60_000)

  test("a pre-change refresh token that escaped the index purge is still refused by its version", async () => {
    const member = await createMember(tenant)
    const before = await signIn(member)
    await nextSecond()
    expect((await changePassword(member, before.access_token)).status).toBe(200)

    await storeRefreshToken(
      "escaped-refresh-token",
      {
        sub: member.id,
        tid: tenant,
        groups: [],
        clientId: "ellmgate-tui",
        authTime: 1,
        issuedAt: Date.now() + 60_000,
        credentialVersion: 0,
      },
      600,
    )
    const res = await refresh("escaped-refresh-token")
    expect(res.status).toBe(400)

    const audits = await sql()`
      SELECT "action", "details" FROM "audit_trail"
      WHERE "tenant_id" = ${tenant} AND "details"->>'reason' = 'refresh_credentials_revoked'
    `
    expect(audits.length).toBeGreaterThanOrEqual(1)
  }, 60_000)

  test("the password change is audited with the revoked refresh tokens and the epoch", async () => {
    const member = await createMember(tenant)
    const first = await signIn(member)
    await signIn(member)
    await nextSecond()
    expect((await changePassword(member, first.access_token)).status).toBe(200)

    const [audit] = await sql()`
      SELECT "details" FROM "audit_trail"
      WHERE "tenant_id" = ${tenant} AND "action" = 'password.change' AND "resource_id" = ${member.id}
    `
    const details = audit?.details as Record<string, unknown> | undefined
    expect(details?.refreshTokensRevoked).toBe(2)
    expect(typeof details?.tokensValidAfter).toBe("string")
  }, 60_000)

  test("console sessions from before the change are refused even when the session index has expired", async () => {
    const member = await createMember(tenant)
    const bystander = await createMember(tenant)
    const sessionFor = (email: string, credentialVersion = 0) =>
      SessionStore.create({
        tenantId: tenant,
        userId: `local:${email}`,
        email,
        displayName: "Member",
        groups: [],
        directoryId: "local",
        idpType: "local",
        idpToken: "",
        idpTokenExp: Math.floor(Date.now() / 1000) + 3600,
        refreshToken: null,
        clientIp: "203.0.113.5",
        credentialVersion,
      })
    const memberSession = await sessionFor(member.email)
    const bystanderSession = await sessionFor(bystander.email)
    await redis.del(`user_sessions:${tenant}:local:${member.email}`)

    const tokens = await signIn(member)
    await nextSecond()
    expect((await changePassword(member, tokens.access_token)).status).toBe(200)

    expect(await SessionStore.get(memberSession.id)).toBeNull()
    expect((await SessionStore.get(bystanderSession.id))?.id).toBe(bystanderSession.id)
    const current = await LocalAdmin.verifyLogin({ email: member.email, password: member.password })
    const freshSession = await sessionFor(member.email, current?.credentialVersion ?? -1)
    expect((await SessionStore.get(freshSession.id))?.id).toBe(freshSession.id)
  }, 60_000)

  test("a sign-in that checked the old password but finished after the change is refused (the race)", async () => {
    const member = await createMember(tenant)
    const raced = await LocalAdmin.verifyLogin({ email: member.email, password: member.password })
    expect(raced?.credentialVersion).toBe(0)
    const tokens = await signIn(member)
    expect((await changePassword(member, tokens.access_token)).status).toBe(200)

    const lateSession = await SessionStore.create({
      tenantId: tenant,
      userId: `local:${member.email}`,
      email: member.email,
      displayName: "Member",
      groups: [],
      directoryId: "local",
      idpType: "local",
      idpToken: "",
      idpTokenExp: Math.floor(Date.now() / 1000) + 3600,
      refreshToken: null,
      clientIp: "203.0.113.5",
      credentialVersion: raced?.credentialVersion ?? 0,
    })
    expect(await SessionStore.get(lateSession.id)).toBeNull()

    await storeRefreshToken(
      "raced-refresh-token",
      {
        sub: member.id,
        tid: tenant,
        groups: [],
        clientId: "ellmgate-tui",
        authTime: Math.floor(Date.now() / 1000),
        issuedAt: Date.now() + 1_000,
        credentialVersion: raced?.credentialVersion ?? 0,
      },
      600,
    )
    expect((await refresh("raced-refresh-token")).status).toBe(400)

    const fresh = await LocalAdmin.verifyLogin({ email: member.email, password: member.password })
    expect(fresh?.credentialVersion).toBe(1)
  }, 60_000)

  test("suspension bumps the version in its own transaction and ends the user's sign-ins", async () => {
    const admin = await createMember(tenant)
    const member = await createMember(tenant)
    const before = await signIn(member)
    const auth = {
      tenantId: tenant,
      userId: admin.id,
      subjectSpace: "console" as const,
      email: admin.email,
      roles: [],
      session: null,
    }
    const change = await suspendUser(auth, member.id)
    expect(change.credentialVersion).toBe(1)
    const [row] = await sql()`SELECT "credential_version", "suspended_at" FROM "user" WHERE "id" = ${member.id}`
    expect(row?.credential_version).toBe(1)
    expect(row?.suspended_at).toBeInstanceOf(Date)
    expect((await refresh(before.refresh_token)).status).toBe(400)
    await restoreUser(auth, member.id)
    expect((await authenticate(before.access_token)).status).toBe(401)
  }, 60_000)

  test("setPassword refuses a stale expected version with 409 and leaves the password alone", async () => {
    const member = await createMember(tenant)
    const identity = await LocalAdmin.verifyLogin({ email: member.email, password: member.password })
    const [before] = await sql()`SELECT "password_hash", "credential_version" FROM "user" WHERE "id" = ${member.id}`
    const error = await LocalAdmin.setPassword({
      userUuid: member.id,
      newPassword: `Stale-${randomBytes(12).toString("base64url")}`,
      expectedCredentialVersion: (identity?.credentialVersion ?? 0) + 1,
    }).then(
      () => null,
      (caught: unknown) => caught,
    )
    expect(error).toMatchObject({ status: 409, code: "credential_conflict" })
    const [after] = await sql()`SELECT "password_hash", "credential_version" FROM "user" WHERE "id" = ${member.id}`
    expect(after?.password_hash).toBe(before?.password_hash)
    expect(after?.credential_version).toBe(before?.credential_version)
  }, 60_000)

  test("two concurrent changes verified against the same version: exactly one wins", async () => {
    const member = await createMember(tenant)
    const identity = await LocalAdmin.verifyLogin({ email: member.email, password: member.password })
    const expected = identity?.credentialVersion ?? 0
    const passwords = [
      `Racer-a-${randomBytes(12).toString("base64url")}`,
      `Racer-b-${randomBytes(12).toString("base64url")}`,
    ]
    const outcomes = await Promise.allSettled(
      passwords.map((newPassword) =>
        LocalAdmin.setPassword({ userUuid: member.id, newPassword, expectedCredentialVersion: expected }),
      ),
    )
    const won = outcomes.filter((outcome) => outcome.status === "fulfilled")
    const lost = outcomes.filter((outcome) => outcome.status === "rejected")
    expect(won).toHaveLength(1)
    expect(lost).toHaveLength(1)
    expect((lost[0] as PromiseRejectedResult).reason).toMatchObject({ status: 409 })
    const [row] = await sql()`SELECT "credential_version" FROM "user" WHERE "id" = ${member.id}`
    expect(row?.credential_version).toBe(expected + 1)
    const winner = passwords[outcomes.findIndex((outcome) => outcome.status === "fulfilled")] ?? ""
    expect(await LocalAdmin.verifyLogin({ email: member.email, password: winner })).not.toBeNull()
  }, 60_000)
  test("a replayed authorization code revokes the refresh token and the access token of its first redemption", async () => {
    const member = await createMember(tenant)
    const { code, verifier } = await challengeCode(member)
    const exchange = { grant_type: "authorization_code", code, code_verifier: verifier }
    const first = await tokenCall(exchange)
    expect(first.status).toBe(200)
    const tokens = (await first.json()) as TokenResponse
    expect((await authenticate(tokens.access_token)).status).toBe(200)

    const replay = await tokenCall(exchange)
    expect(replay.status).toBe(400)
    expect(await replay.json()).toEqual({ error: "invalid_grant" })

    const refreshed = await refresh(tokens.refresh_token)
    expect(refreshed.status).toBe(400)
    expect((await authenticate(tokens.access_token)).status).toBe(401)
    const fresh = await signIn(member)
    expect((await authenticate(fresh.access_token)).status).toBe(200)
  })
})
