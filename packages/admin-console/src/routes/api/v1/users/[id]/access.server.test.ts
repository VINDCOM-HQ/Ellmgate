import { describe, it, expect, mock, beforeEach } from "bun:test"
import type { SQL } from "drizzle-orm"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  principal,
  projectRows,
  routeEvent,
  rowMatches,
} from "#lib/server/route-access.test-fixture.ts"

const USER_ID = "b0000000-0000-1000-8000-000000000002"
const FOREIGN_USER_ID = "c9000000-0000-1000-8000-000000000009"

const access = createAccessSimulator()

const userRows: Record<string, unknown>[] = [
  {
    id: USER_ID,
    tenantId: HOME_TENANT_ID,
    email: "human@corp.example",
    displayName: "Human",
    idpUserId: "oidc-subject-1",
    passwordHash: "$argon2id$secret",
    enabled: true,
  },
  {
    id: FOREIGN_USER_ID,
    tenantId: FOREIGN_TENANT_ID,
    email: "foreign@other.example",
    displayName: "Foreign",
    idpUserId: "oidc-subject-9",
    passwordHash: "$argon2id$foreign",
    enabled: true,
  },
]

import * as __actualAuth from "#lib/server/auth.ts"
mock.module("#lib/server/auth.ts", () => ({
  ...__actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))

import * as __actualDepartmentAuth from "#lib/server/department-auth.ts"
mock.module("#lib/server/department-auth.ts", () => ({
  ...__actualDepartmentAuth,
  requireAnyPermission: access.requireAnyPermission,
  getMergedPermissionFlags: access.getMergedPermissionFlags,
  resolveAllowedDepartmentIds: access.resolveAllowedDepartmentIds,
}))

import * as __actualObservabilityAccess from "#lib/server/observability-access.ts"
mock.module("#lib/server/observability-access.ts", () => ({
  ...__actualObservabilityAccess,
  listUserIdsInDepartments: async (_tenantId: string, departmentIds: string[]) =>
    departmentIds.includes("dept-a") ? [USER_ID] : [],
}))

mock.module("#lib/server/audit.ts", () => ({ auditLog: async () => undefined }))

const selectFrom = (projection?: Record<string, unknown>) => ({
  from: () => ({
    where: (condition: SQL) => {
      const matches = projectRows(
        userRows.filter((row) => rowMatches(row, condition)),
        projection,
      )
      return Object.assign(Promise.resolve(projection ? matches : []), { limit: () => Promise.resolve(matches) })
    },
  }),
})

mock.module("#lib/server/enrollment/revocation-events.ts", () => ({ recordBotRevocation: async () => undefined }))
mock.module("#lib/server/user-credential-revocation.ts", () => ({
  revokeUserCredentials: async () => ({ sessionsRevoked: 0, refreshTokensRevoked: 0 }),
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

const dbMock = {
  select: selectFrom,
  execute: async () => [{ locked: true }],
  transaction: <T>(work: (tx: unknown) => Promise<T>) => work(dbMock),
  update: () => ({
    set: (values: Record<string, unknown>) => ({
      where: (condition: SQL) => ({
        returning: (projection?: Record<string, unknown>) =>
          Promise.resolve(
            projectRows(
              userRows.filter((row) => rowMatches(row, condition)).map((row) => ({ ...row, ...values })),
              projection,
            ),
          ),
      }),
    }),
  }),
}

mock.module("#db", () => ({ db: () => dbMock }))

const { GET, PATCH } = await import("./+server")

const getEvent = (id: string) => routeEvent(`http://localhost/api/v1/users/${id}`, {}, { id })
const patchEvent = (id: string, body: unknown) =>
  routeEvent(
    `http://localhost/api/v1/users/${id}`,
    { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    { id },
  )

describe("GET /api/v1/users/[id]", () => {
  beforeEach(() => access.signIn(adminPrincipal()))

  it("returns 401 when unauthenticated", async () => {
    access.signOut()
    expect((await GET(getEvent(USER_ID))).status).toBe(401)
  })

  it("returns 403 for a member without a directory permission", async () => {
    access.signIn(principal())
    expect((await GET(getEvent(USER_ID))).status).toBe(403)
  })

  it("returns 400 for a non-UUID id", async () => {
    expect((await GET(getEvent("not-a-uuid"))).status).toBe(400)
  })

  it("returns 404 for a user in a foreign tenant", async () => {
    expect((await GET(getEvent(FOREIGN_USER_ID))).status).toBe(404)
  })

  it("returns a user in the department subtree to a department-scoped viewer", async () => {
    access.signIn(principal({ flags: { view_department_usage: true }, departmentIds: ["dept-a"] }))
    expect((await GET(getEvent(USER_ID))).status).toBe(200)
  })

  it("returns 404 for a user outside the department subtree (IDOR)", async () => {
    access.signIn(principal({ flags: { view_department_usage: true }, departmentIds: ["dept-b"] }))
    expect((await GET(getEvent(USER_ID))).status).toBe(404)
  })

  it("returns the user without a password hash", async () => {
    const res = await GET(getEvent(USER_ID))
    expect(res.status).toBe(200)
    expect(res.headers.get("cache-control")).toBe("no-store")
    const text = await res.text()
    expect(text).toContain(USER_ID)
    expect(text).not.toContain("passwordHash")
    expect(text).not.toContain("argon2id")
  })
})

describe("PATCH /api/v1/users/[id]", () => {
  beforeEach(() => access.signIn(adminPrincipal()))

  it("returns 403 for a non-admin", async () => {
    access.signIn(principal({ flags: { manage_departments: true } }))
    expect((await PATCH(patchEvent(USER_ID, { enabled: false }))).status).toBe(403)
  })

  it("returns 400 for an invalid body", async () => {
    expect((await PATCH(patchEvent(USER_ID, { enabled: "no" }))).status).toBe(400)
  })

  it("returns 404 for a foreign-tenant user", async () => {
    expect((await PATCH(patchEvent(FOREIGN_USER_ID, { enabled: false }))).status).toBe(404)
  })

  it("never echoes the password hash in the update response", async () => {
    const res = await PATCH(patchEvent(USER_ID, { enabled: false }))
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).not.toContain("passwordHash")
    expect(text).not.toContain("argon2id")
  })
})
