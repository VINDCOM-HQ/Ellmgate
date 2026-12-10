import { beforeEach, describe, expect, it, mock } from "bun:test"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import { PgDialect } from "drizzle-orm/pg-core"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "a0000000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "a0000000-0000-4000-8000-0000000000ff"
const ADMIN_DB_ID = "b0000000-0000-4000-8000-000000000001"
const ADMIN_SUBJECT = "admin-subject"
const TARGET_ID = "c0000000-0000-4000-8000-000000000002"
const OWNER_ID = "c0000000-0000-4000-8000-000000000003"
const FOREIGN_ID = "c0000000-0000-4000-8000-000000000004"
const BUMPED_AT = new Date("2026-10-22T05:00:01.000Z")

type UserRow = Record<string, unknown> & { id: string; tenantId: string }

let role: "admin" | "member" | "anonymous" = "admin"
let users: UserRow[] = []
const updates: Array<Record<string, unknown>> = []
const revoked: Array<{ tenantId: string; subject: string }> = []
const audits: Array<Record<string, unknown>> = []
const keyRevocations: Array<{ tenantId: string; userId: string; suspending: boolean }> = []

function user(overrides: Partial<UserRow> & { id: string }): UserRow {
  return {
    tenantId: TENANT,
    idpUserId: `idp-${overrides.id}`,
    entraObjectId: `idp-${overrides.id}`,
    email: "target@corp.example",
    authSource: "oidc",
    isOwner: false,
    suspendedAt: null,
    suspendedBy: null,
    ...overrides,
  }
}

function paramsOf(condition: unknown): unknown[] {
  return new PgDialect().sqlToQuery(condition as never).params
}

mock.module("#lib/server/console-access-holders.ts", () => ({
  ConsoleAccessHolders: {
    serialise: async <T>(_tenantId: string, work: (tx: unknown) => Promise<T>): Promise<T> => work(null),
    guard: async () => undefined,
    withoutUser: () => (state: unknown) => state,
    withoutRole: () => (state: unknown) => state,
    withRole: () => (state: unknown) => state,
  },
}))
const enforcedTargets: Array<{ userId: string; action: string }> = []
let refuseTargets = false

mock.module("#lib/server/admin-target-authority.ts", () => ({
  AdminTargetAuthority: {
    CODE: "admin_user_change_forbidden",
    enforce: async (_auth: unknown, _request: Request, userId: string, action: string) => {
      enforcedTargets.push({ userId, action })
      if (refuseTargets) {
        const { ApiError: Refusal } = await import("@vindcom/platform-core/http/api-error")
        throw new Refusal(403, "Only a Global Administrator can change this user.", "admin_user_change_forbidden")
      }
    },
  },
}))

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: (condition: unknown) => ({
          limit: async () => {
            const [id, tenantId] = paramsOf(condition)
            return users.filter((row) => row.id === id && row.tenantId === tenantId)
          },
        }),
      }),
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: async (condition: unknown) => {
          const [id, tenantId] = paramsOf(condition).slice(-2)
          updates.push(values)
          users = users.map((row) => (row.id === id && row.tenantId === tenantId ? { ...row, ...values } : row))
        },
      }),
    }),
  }),
}))

mock.module("#lib/server/enrollment/user-key-suspension.ts", () => ({
  suspendAndRevokeUserKeys: async (input: {
    tenantId: string
    userId: string
    suspendedAt: Date
    suspendedBy: string | null
  }) => {
    updates.push({ suspendedAt: input.suspendedAt, suspendedBy: input.suspendedBy })
    users = users.map((row) =>
      row.id === input.userId && row.tenantId === input.tenantId
        ? { ...row, suspendedAt: input.suspendedAt, suspendedBy: input.suspendedBy }
        : row,
    )
    keyRevocations.push({ tenantId: input.tenantId, userId: input.userId, suspending: true })
    return { userKeysRevoked: 2, credentials: { credentialVersion: 3, tokensValidAfter: BUMPED_AT } }
  },
  revokeKeysOfSuspendedUser: async (input: { tenantId: string; userId: string }) => {
    keyRevocations.push({ tenantId: input.tenantId, userId: input.userId, suspending: false })
    return { userKeysRevoked: 0, credentials: { credentialVersion: 4, tokensValidAfter: BUMPED_AT } }
  },
}))

import * as actualAuth from "#lib/server/auth.ts"
mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireRole: async () => {
    if (role === "anonymous") throw new ApiError(401, "Unauthorized")
    if (role !== "admin") throw new ApiError(403, "Forbidden")
    return { tenantId: TENANT, userId: ADMIN_SUBJECT, email: "admin@corp.example", roles: ["admin"], session: null }
  },
}))

mock.module("#lib/server/agent-caller.ts", () => ({
  findAgentCallerUser: async () => ({
    id: ADMIN_DB_ID,
    email: "admin@corp.example",
    displayName: "Admin",
    suspendedAt: null,
  }),
}))

mock.module("#lib/server/session-store.ts", () => ({
  SessionStore: {
    revokeAllForUser: async (tenantId: string, subject: string) => {
      revoked.push({ tenantId, subject })
      return 1
    },
  },
}))

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, status: number, options: Record<string, unknown>) => {
    audits.push({ status, ...options })
  },
}))

const { POST, DELETE } = await import("./+server")

function call(handler: typeof POST, id: string) {
  return handler({
    request: new Request(`http://localhost/api/v1/users/${id}/suspension`, {
      method: handler === POST ? "POST" : "DELETE",
    }),
    params: { id },
  } as never)
}

describe("POST/DELETE /api/v1/users/[id]/suspension", () => {
  beforeEach(() => {
    role = "admin"
    users = [
      user({ id: TARGET_ID }),
      user({ id: OWNER_ID, isOwner: true }),
      user({ id: FOREIGN_ID, tenantId: FOREIGN_TENANT }),
      user({ id: ADMIN_DB_ID, idpUserId: ADMIN_SUBJECT, entraObjectId: ADMIN_SUBJECT }),
    ]
    updates.length = 0
    revoked.length = 0
    audits.length = 0
    keyRevocations.length = 0
  })

  it("revokes the user's device keys on every machine in the suspension transaction and audits the count", async () => {
    expect((await call(POST, TARGET_ID)).status).toBe(200)
    expect(keyRevocations).toEqual([{ tenantId: TENANT, userId: TARGET_ID, suspending: true }])
    expect((audits[0]?.details as { userKeysRevoked: number }).userKeysRevoked).toBe(2)
    expect((await call(POST, TARGET_ID)).status).toBe(200)
    expect(keyRevocations.at(-1)).toEqual({ tenantId: TENANT, userId: TARGET_ID, suspending: false })
  })

  it("returns 401 when unauthenticated", async () => {
    role = "anonymous"
    expect((await call(POST, TARGET_ID)).status).toBe(401)
    expect(updates).toHaveLength(0)
  })

  it("returns 403 for a non-admin", async () => {
    role = "member"
    expect((await call(POST, TARGET_ID)).status).toBe(403)
    expect((await call(DELETE, TARGET_ID)).status).toBe(403)
    expect(updates).toHaveLength(0)
  })

  it("suspends a user, revokes every console session and audits the changed fields", async () => {
    const res = await call(POST, TARGET_ID)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { suspendedAt: string; suspendedBy: string } }
    expect(body.data.suspendedBy).toBe(ADMIN_DB_ID)
    expect(body.data.suspendedAt).toBeTruthy()
    expect(updates[0]).toMatchObject({ suspendedBy: ADMIN_DB_ID })
    expect(revoked.map((row) => row.subject).sort()).toEqual([TARGET_ID, `idp-${TARGET_ID}`].sort())
    expect(revoked.every((row) => row.tenantId === TENANT)).toBe(true)
    expect(audits[0]).toMatchObject({ action: "user.suspend", resource: "user", resourceId: TARGET_ID })
    expect(audits[0]?.details).toMatchObject({ change: { v: 1, fields: ["suspendedAt", "suspendedBy"], masked: [] } })
    expect(audits[0]?.details).not.toHaveProperty("before")
    expect(audits[0]?.details).not.toHaveProperty("after")
  })

  it("bumps the credential version inside the suspension transaction and audits it", async () => {
    expect((await call(POST, TARGET_ID)).status).toBe(200)
    expect(updates.some((values) => "tokensValidAfter" in values || "credentialVersion" in values)).toBe(false)
    expect(audits[0]?.details).toMatchObject({ credentialVersion: 3, tokensValidAfter: BUMPED_AT.toISOString() })
    expect((await call(POST, TARGET_ID)).status).toBe(200)
    expect(audits.at(-1)?.details).toMatchObject({ credentialVersion: 4 })
  })

  it("restores a suspended user and audits it", async () => {
    await call(POST, TARGET_ID)
    const res = await call(DELETE, TARGET_ID)
    expect(res.status).toBe(204)
    expect(await res.text()).toBe("")
    expect(updates.at(-1)).toEqual({ suspendedAt: null, suspendedBy: null })
    expect(audits.at(-1)).toMatchObject({
      action: "user.restore",
      resourceId: TARGET_ID,
      details: { change: { v: 1, fields: ["suspendedAt"], masked: [] } },
    })
  })

  it("refuses to suspend yourself or the owner", async () => {
    const self = await call(POST, ADMIN_DB_ID)
    expect(self.status).toBe(422)
    expect(((await self.json()) as { error: { code: string } }).error.code).toBe("self_action_refused")
    expect((await call(POST, OWNER_ID)).status).toBe(403)
    expect(updates).toHaveLength(0)
  })

  it("refuses a User Administrator suspending or restoring someone who can sign in to the console", async () => {
    refuseTargets = true
    const suspended = await call(POST, TARGET_ID)
    const restored = await call(DELETE, TARGET_ID)
    refuseTargets = false
    expect(suspended.status).toBe(403)
    expect(restored.status).toBe(403)
    expect(((await suspended.json()) as { error: { code: string } }).error.code).toBe("admin_user_change_forbidden")
    expect(enforcedTargets.slice(-2)).toEqual([
      { userId: TARGET_ID, action: "suspend" },
      { userId: TARGET_ID, action: "restore" },
    ])
    expect(updates).toHaveLength(0)
    expect(keyRevocations).toHaveLength(0)
  })

  it("returns 404 for a foreign-tenant user (IDOR negative control) and a malformed id", async () => {
    expect((await call(POST, FOREIGN_ID)).status).toBe(404)
    expect((await call(DELETE, FOREIGN_ID)).status).toBe(404)
    expect((await call(POST, "not-a-uuid")).status).toBe(400)
    expect(updates).toHaveLength(0)
    expect(revoked).toHaveLength(0)
    expect(keyRevocations).toHaveLength(0)
  })
})

describe("/api/v1/users/c1000000-0000-4000-8000-000000000001/suspension CSRF guard", () => {
  it("requires a CSRF token for POST and DELETE", () => {
    expect(requiresCsrfCheck("/api/v1/users/c1000000-0000-4000-8000-000000000001/suspension", "POST")).toBe(true)
    expect(requiresCsrfCheck("/api/v1/users/c1000000-0000-4000-8000-000000000001/suspension", "DELETE")).toBe(true)
  })
})
