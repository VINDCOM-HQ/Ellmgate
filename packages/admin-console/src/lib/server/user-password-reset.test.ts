import { beforeEach, describe, expect, it, mock } from "bun:test"
import { PgDialect } from "drizzle-orm/pg-core"
import type { AuthContext } from "#lib/server/auth.ts"

const TENANT = "a0000000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "a0000000-0000-4000-8000-0000000000ff"
const ADMIN_ID = "b0000000-0000-4000-8000-000000000001"
const TARGET_ID = "c0000000-0000-4000-8000-000000000002"
const OWNER_ID = "c0000000-0000-4000-8000-000000000003"
const FOREIGN_ID = "c0000000-0000-4000-8000-000000000004"
const NOW = new Date("2026-11-07T00:00:00.000Z")

type Row = {
  id: string
  tenantId: string
  email: string
  idpUserId: string
  authSource: string
  isOwner: boolean
  enabled: boolean
  idpGroupsSnapshot: string[] | null
}

let users: Row[] = []
let authMode: "local" | "oidc" = "local"
let attemptsAllowed = true
let adminPasswordValid = true
let actorIsOwner = false
let adminSubjects = new Set<string>()
let revocationCounts: { sessionsRevoked: number | null; refreshTokensRevoked: number | null } = {
  sessionsRevoked: 2,
  refreshTokensRevoked: 1,
}
const roleLookups: Array<Record<string, unknown>> = []
const resets: Array<Record<string, unknown>> = []
const revocations: Array<Record<string, unknown>> = []

function row(overrides: Partial<Row> & { id: string }): Row {
  return {
    tenantId: TENANT,
    email: "member@corp.example",
    idpUserId: `local:${overrides.id}@corp.example`,
    authSource: "local",
    isOwner: false,
    enabled: true,
    idpGroupsSnapshot: null,
    ...overrides,
  }
}

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: (condition: unknown) => ({
          limit: async () => {
            const [id, tenantId] = new PgDialect().sqlToQuery(condition as never).params
            return users.filter((user) => user.id === id && user.tenantId === tenantId)
          },
        }),
      }),
    }),
  }),
}))
mock.module("#lib/server/auth-mode.ts", () => ({ resolveAuthMode: () => authMode }))
mock.module("#lib/server/rate-limiters.ts", () => ({ consumePasswordGrantAttempt: async () => attemptsAllowed }))
mock.module("#lib/server/local-admin.ts", () => ({
  LocalAdmin: {
    resolveLocalUser: async () => ({ userUuid: ADMIN_ID, isOwner: actorIsOwner }),
    verifyCurrentPassword: async () => adminPasswordValid,
    resetToTemporaryPassword: async (input: Record<string, unknown>) => {
      resets.push(input)
      return { credentialVersion: 4, tokensValidAfter: NOW }
    },
  },
}))
mock.module("#lib/server/user-credential-revocation.ts", () => ({
  revokeUserCredentials: async (input: Record<string, unknown>) => {
    revocations.push(input)
    return revocationCounts
  },
}))
mock.module("#lib/server/subject-role-resolution.ts", () => ({
  loadTenantRolesForSubject: async (input: { subjectId: string; groups: string[] }) => {
    roleLookups.push(input)
    return adminSubjects.has(input.subjectId) ? [{ id: "role-admin", permissions: { console_access: true } }] : []
  },
}))

const { resetUserPassword } = await import("./user-password-reset")

function auth(overrides: Partial<AuthContext> = {}): AuthContext {
  return {
    tenantId: TENANT,
    userId: "local:admin@corp.example",
    email: "admin@corp.example",
    roles: [],
    session: { id: "session", displayName: "Alex Admin" } as AuthContext["session"],
    ...overrides,
  }
}

function reset(targetUserId: string, overrides: Record<string, unknown> = {}) {
  return resetUserPassword({
    auth: auth(),
    targetUserId,
    adminPassword: "admin-password-123",
    clientAddress: "203.0.113.5",
    now: NOW,
    ...overrides,
  })
}

async function refusal(promise: Promise<unknown>) {
  return promise.then(
    () => null,
    (error: unknown) => error,
  )
}

describe("resetUserPassword", () => {
  beforeEach(() => {
    users = [
      row({ id: TARGET_ID }),
      row({ id: OWNER_ID, isOwner: true }),
      row({ id: FOREIGN_ID, tenantId: FOREIGN_TENANT }),
      row({ id: ADMIN_ID, email: "admin@corp.example" }),
    ]
    authMode = "local"
    attemptsAllowed = true
    adminPasswordValid = true
    actorIsOwner = false
    adminSubjects = new Set()
    revocationCounts = { sessionsRevoked: 2, refreshTokensRevoked: 1 }
    roleLookups.length = 0
    resets.length = 0
    revocations.length = 0
  })

  it("issues a generated temporary password, forces a change and signs the user out everywhere", async () => {
    const outcome = await reset(TARGET_ID)
    expect(outcome.temporaryPassword).toHaveLength(20)
    expect(outcome.expiresAt.toISOString()).toBe("2026-11-10T00:00:00.000Z")
    expect(resets).toEqual([
      {
        tenantId: TENANT,
        userUuid: TARGET_ID,
        temporaryPassword: outcome.temporaryPassword,
        email: "member@corp.example",
        now: NOW,
        resetBy: "Alex Admin",
      },
    ])
    expect(revocations).toEqual([
      { tenantId: TENANT, userUuid: TARGET_ID, subjects: [TARGET_ID, `local:${TARGET_ID}@corp.example`] },
    ])
  })

  it("always generates the temporary password, ignoring any supplied one", async () => {
    const outcome = await reset(TARGET_ID, { temporaryPassword: "Chosen-Temporary-2026" })
    expect(outcome.temporaryPassword).not.toBe("Chosen-Temporary-2026")
    expect(outcome.temporaryPassword).toHaveLength(20)
  })

  it("refuses an administrator resetting another administrator unless they are the owner", async () => {
    adminSubjects = new Set([`local:${TARGET_ID}@corp.example`])
    expect(await refusal(reset(TARGET_ID))).toMatchObject({ status: 403, code: "owner_required" })
    expect(resets).toEqual([])
    expect(roleLookups).toEqual([{ tenantId: TENANT, subjectId: `local:${TARGET_ID}@corp.example`, groups: [] }])
    actorIsOwner = true
    expect((await reset(TARGET_ID)).userId).toBe(TARGET_ID)
  })

  it("resolves the target's roles from its group snapshot", async () => {
    users = [row({ id: TARGET_ID, idpGroupsSnapshot: ["engineering"] })]
    await reset(TARGET_ID)
    expect(roleLookups[0]).toMatchObject({ groups: ["engineering"] })
  })

  it("combines the owner flag with the owner's group snapshot, dropping reserved names from the snapshot", async () => {
    users = [row({ id: OWNER_ID, isOwner: true, idpGroupsSnapshot: ["engineering", "local_admin_group"] })]
    await refusal(reset(OWNER_ID))
    expect(roleLookups[0]).toMatchObject({ groups: ["local_admin_group", "engineering"] })
  })

  it("never resolves the owner group from a non-owner's identity provider snapshot", async () => {
    users = [row({ id: TARGET_ID, idpGroupsSnapshot: ["local_admin_group", "LOCAL_ADMIN_GROUP", "engineering"] })]
    await reset(TARGET_ID)
    expect(roleLookups[0]).toMatchObject({ groups: ["engineering"] })
  })

  it("reports when some sessions or refresh tokens could not be revoked", async () => {
    revocationCounts = { sessionsRevoked: null, refreshTokensRevoked: 1 }
    const outcome = await reset(TARGET_ID)
    expect(outcome.revoked).toEqual({ sessionsRevoked: null, refreshTokensRevoked: 1 })
  })

  it("hides a hidden service account as if it did not exist", async () => {
    const hidden = "c0000000-0000-4000-8000-00000000000a"
    users = [...users, row({ id: hidden, authSource: "service" })]
    expect(await refusal(reset(hidden))).toMatchObject({ status: 404 })
    expect(resets).toEqual([])
  })

  it("records the admin's email as the resetter when the session has no display name", async () => {
    await resetUserPassword({
      auth: auth({ session: { id: "session", displayName: "  " } as AuthContext["session"] }),
      targetUserId: TARGET_ID,
      adminPassword: "admin-password-123",
      clientAddress: "203.0.113.5",
      now: NOW,
    })
    expect(resets[0]).toMatchObject({ resetBy: "admin@corp.example" })
  })

  it("never reaches a user in another tenant", async () => {
    expect(await refusal(reset(FOREIGN_ID))).toMatchObject({ status: 404 })
    expect(resets).toEqual([])
  })

  it("refuses the owner account", async () => {
    expect(await refusal(reset(OWNER_ID))).toMatchObject({ status: 403, code: "owner_reset" })
    expect(resets).toEqual([])
  })

  it("refuses the admin's own account", async () => {
    expect(await refusal(reset(ADMIN_ID))).toMatchObject({ status: 400, code: "self_reset" })
  })

  it("refuses when single sign-on is configured", async () => {
    authMode = "oidc"
    expect(await refusal(reset(TARGET_ID))).toMatchObject({ status: 403, code: "local_auth_required" })
  })

  it("refuses a bearer-token caller without an interactive session", async () => {
    const outcome = refusal(
      resetUserPassword({
        auth: auth({ session: null }),
        targetUserId: TARGET_ID,
        adminPassword: "admin-password-123",
        clientAddress: "203.0.113.5",
        now: NOW,
      }),
    )
    expect(await outcome).toMatchObject({ status: 403, code: "session_required" })
  })

  it("requires the admin to re-enter their own password", async () => {
    expect(await refusal(reset(TARGET_ID, { adminPassword: undefined }))).toMatchObject({
      status: 400,
      code: "password_required",
    })
    expect(resets).toEqual([])
  })

  it("refuses a wrong admin password without changing anything", async () => {
    adminPasswordValid = false
    expect(await refusal(reset(TARGET_ID))).toMatchObject({ status: 403, code: "reauthentication_failed" })
    expect(resets).toEqual([])
    expect(revocations).toEqual([])
  })

  it("rate-limits re-authentication attempts", async () => {
    attemptsAllowed = false
    expect(await refusal(reset(TARGET_ID))).toMatchObject({ status: 429, code: "rate_limited" })
    expect(resets).toEqual([])
  })

  it("refuses an integration service account", async () => {
    users = [...users, row({ id: "c0000000-0000-4000-8000-000000000009", idpUserId: "integration:svc" })]
    const outcome = await refusal(reset("c0000000-0000-4000-8000-000000000009"))
    expect(outcome).toMatchObject({ status: 400, code: "not_local_account" })
  })

  it("refuses a disabled user with user_disabled before asking for the admin password, and changes nothing", async () => {
    const disabled = "c0000000-0000-4000-8000-00000000000a"
    users = [...users, row({ id: disabled, enabled: false })]
    attemptsAllowed = false
    expect(await refusal(reset(disabled))).toMatchObject({
      status: 409,
      code: "user_disabled",
      message: "This account is disabled. Enable it before resetting its password.",
    })
    expect(resets).toEqual([])
    expect(revocations).toEqual([])
  })
})
