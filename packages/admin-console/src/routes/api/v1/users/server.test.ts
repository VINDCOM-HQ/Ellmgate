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

const HUMAN_USER_ID = "b0000000-0000-1000-8000-000000000002"
const SERVICE_USER_ID = "c0000000-0000-1000-8000-000000000003"
const FOREIGN_USER_ID = "c9000000-0000-1000-8000-000000000009"
const KEY_ID = "d0000000-0000-1000-8000-000000000004"
const EVAL_PRINCIPAL_ID = "c0000000-0000-1000-8000-0000000000e1"

const access = createAccessSimulator()

const userRows: Record<string, unknown>[] = [
  {
    id: HUMAN_USER_ID,
    tenantId: HOME_TENANT_ID,
    email: "human@corp.example",
    displayName: "Human User",
    entraObjectId: "entra-1",
    idpUserId: "oidc-subject-1",
    authSource: "local",
    passwordHash: "$argon2id$v=19$m=65536,t=3,p=4$c2FsdA$aGFzaA",
    enabled: true,
  },
  {
    id: SERVICE_USER_ID,
    tenantId: HOME_TENANT_ID,
    email: "integration-n8n@corp.example",
    displayName: "n8n",
    entraObjectId: "",
    idpUserId: "integration:key-hash",
    authSource: "oidc",
    passwordHash: null,
    enabled: true,
  },
  {
    id: EVAL_PRINCIPAL_ID,
    tenantId: HOME_TENANT_ID,
    email: "evaluations.service@ellmgate.invalid",
    displayName: "Evaluations service",
    entraObjectId: "service:evaluations",
    idpUserId: "service:evaluations",
    authSource: "service",
    passwordHash: null,
    enabled: true,
  },
  {
    id: FOREIGN_USER_ID,
    tenantId: FOREIGN_TENANT_ID,
    email: "foreign@other.example",
    displayName: "Foreign",
    entraObjectId: "entra-9",
    idpUserId: "oidc-subject-9",
    authSource: "local",
    passwordHash: "$argon2id$foreign",
    enabled: true,
  },
]

const keyRows: Record<string, unknown>[] = [
  {
    id: KEY_ID,
    tenantId: HOME_TENANT_ID,
    actingUserId: SERVICE_USER_ID,
    assignedUserId: null,
    label: "n8n",
    roleIds: ["role-1"],
    revoked: false,
  },
  {
    id: "e0000000-0000-1000-8000-000000000005",
    tenantId: HOME_TENANT_ID,
    actingUserId: HUMAN_USER_ID,
    assignedUserId: HUMAN_USER_ID,
    label: "langchain",
    roleIds: ["role-2"],
    revoked: false,
  },
]

const capturedProjections: Array<Record<string, unknown> | undefined> = []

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

const departmentMembers: Record<string, string[]> = { "dept-a": [HUMAN_USER_ID] }
const membershipLookups: Array<{ tenantId: string; departmentIds: string[] }> = []

import * as __actualObservabilityAccess from "#lib/server/observability-access.ts"
mock.module("#lib/server/observability-access.ts", () => ({
  ...__actualObservabilityAccess,
  listUserIdsInDepartments: async (tenantId: string, departmentIds: string[]) => {
    membershipLookups.push({ tenantId, departmentIds })
    return departmentIds.flatMap((id) => departmentMembers[id] ?? [])
  },
}))

mock.module("#lib/server/actor-user.ts", () => ({
  resolveActorUserId: async (auth: { readonly userId: string }) => auth.userId,
}))

import * as __actualDeptUtils from "#lib/server/department-utils.ts"
mock.module("#lib/server/department-utils.ts", () => ({
  ...__actualDeptUtils,
  listCurrentPrimaryDepartmentsForTenant: async () => [],
  resolveDepartmentFromIdpGroups: async () => null,
}))

const roleMatchLookups: string[] = []
mock.module("#lib/server/user-role-matches.ts", () => ({
  loadMatchedRoleIdsByUser: async (tenantId: string) => {
    roleMatchLookups.push(tenantId)
    return new Map([[HUMAN_USER_ID, ["role-assigned"]]])
  },
}))

const fakeDb = () => ({
  select: (projection?: Record<string, unknown>) => ({
    from: () => ({
      where: (condition: SQL) => {
        capturedProjections.push(projection)
        const source = projection && "actingUserId" in projection ? keyRows : userRows
        return Promise.resolve(
          projectRows(
            source.filter((row) => rowMatches(row, condition)),
            projection,
          ),
        )
      },
    }),
  }),
})

mock.module("#db", () => ({
  db: fakeDb,
  withTenantDbTransaction: async (_tenantId: string, callback: (tx: ReturnType<typeof fakeDb>) => Promise<unknown>) =>
    callback(fakeDb()),
}))

const { GET } = await import("./+server")

const listEvent = (query = "") => routeEvent(`http://localhost/api/v1/users${query}`)

describe("GET /api/v1/users", () => {
  beforeEach(() => {
    capturedProjections.length = 0
    membershipLookups.length = 0
    access.signIn(adminPrincipal())
  })

  it("returns 401 when unauthenticated", async () => {
    access.signOut()
    const res = await GET(listEvent())
    expect(res.status).toBe(401)
  })

  it("returns 403 for a member without a directory permission", async () => {
    access.signIn(principal({ flags: { use_agent: true } }))
    const res = await GET(listEvent())
    expect(res.status).toBe(403)
  })

  it("allows a department manager to read the directory", async () => {
    access.signIn(principal({ flags: { manage_departments: true } }))
    const res = await GET(listEvent())
    expect(res.status).toBe(200)
  })

  it("never returns a password hash and never selects the column", async () => {
    const res = await GET(listEvent("?includeServiceAccounts=true"))
    const text = await res.text()
    expect(text).not.toContain("passwordHash")
    expect(text).not.toContain("argon2id")
    const userProjection = capturedProjections.find((p) => p && "email" in p)
    expect(userProjection).toBeDefined()
    expect(Object.keys(userProjection ?? {})).not.toContain("passwordHash")
  })

  it("returns each user's matched role ids from the tenant's role assignments", async () => {
    const res = await GET(listEvent("?includeServiceAccounts=true"))
    const body = (await res.json()) as { data: Array<{ id: string; matchedRoleIds: string[] }> }
    expect(roleMatchLookups.at(-1)).toBe(HOME_TENANT_ID)
    expect(body.data.find((u) => u.id === HUMAN_USER_ID)?.matchedRoleIds).toEqual(["role-assigned"])
    expect(body.data.find((u) => u.id === SERVICE_USER_ID)?.matchedRoleIds).toEqual([])
  })

  it("does not return users from a foreign tenant", async () => {
    const res = await GET(listEvent("?includeServiceAccounts=true"))
    const body = (await res.json()) as { data: Array<{ id: string }> }
    expect(body.data.map((u) => u.id)).not.toContain(FOREIGN_USER_ID)
  })

  it("scopes the directory to the caller's tenant when the caller is a foreign-tenant admin", async () => {
    access.signIn(adminPrincipal({ tenantId: FOREIGN_TENANT_ID }))
    const res = await GET(listEvent("?includeServiceAccounts=true"))
    const body = (await res.json()) as { data: Array<{ id: string }> }
    expect(body.data.map((u) => u.id)).toEqual([FOREIGN_USER_ID])
  })

  it("excludes integration service accounts by default", async () => {
    const res = await GET(listEvent())
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data).toHaveLength(1)
    expect(body.data[0].id).toBe(HUMAN_USER_ID)
    expect(body.data[0].accountKind).toBe("human")
    expect(body.data[0].integrationKeys).toEqual([
      { id: "e0000000-0000-1000-8000-000000000005", label: "langchain", roleIds: ["role-2"], revoked: false },
    ])
  })

  it("includes service accounts when includeServiceAccounts=true", async () => {
    const res = await GET(listEvent("?includeServiceAccounts=true"))
    const body = await res.json()
    expect(body.data).toHaveLength(2)
    const service = body.data.find((u: { id: string }) => u.id === SERVICE_USER_ID)
    expect(service.accountKind).toBe("integration")
    expect(service.integrationKeys).toEqual([{ id: KEY_ID, label: "n8n", roleIds: ["role-1"], revoked: false }])
    expect(service.integrationKey).toEqual(service.integrationKeys[0])
  })

  it("never lists the evaluation service principal, even with includeServiceAccounts=true", async () => {
    for (const query of ["", "?includeServiceAccounts=true"]) {
      const body = await (await GET(listEvent(query))).json()
      expect(body.data.map((u: { id: string }) => u.id)).not.toContain(EVAL_PRINCIPAL_ID)
    }
  })

  it("confines a department-scoped viewer to users in their department subtree", async () => {
    access.signIn(principal({ flags: { view_department_usage: true }, departmentIds: ["dept-a"] }))
    const res = await GET(listEvent("?includeServiceAccounts=true"))
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: Array<{ id: string }> }
    expect(body.data.map((u) => u.id)).toEqual([HUMAN_USER_ID])
    expect(membershipLookups).toEqual([{ tenantId: HOME_TENANT_ID, departmentIds: ["dept-a"] }])
  })

  it("leaves role matches out for a department viewer who cannot read roles", async () => {
    access.signIn(principal({ flags: { view_department_usage: true }, departmentIds: ["dept-a"] }))
    const lookupsBefore = roleMatchLookups.length
    const body = (await (await GET(listEvent())).json()) as { data: Array<Record<string, unknown>> }
    expect(body.data.length).toBeGreaterThan(0)
    for (const user of body.data) expect(user).not.toHaveProperty("matchedRoleIds")
    expect(roleMatchLookups.length).toBe(lookupsBefore)
  })

  it("hides users outside the department subtree (IDOR)", async () => {
    access.signIn(principal({ flags: { view_department_usage: true }, departmentIds: ["dept-b"] }))
    const res = await GET(listEvent("?includeServiceAccounts=true"))
    const body = (await res.json()) as { data: Array<{ id: string }> }
    expect(body.data.map((u) => u.id)).not.toContain(HUMAN_USER_ID)
    expect(body.data.map((u) => u.id)).not.toContain(SERVICE_USER_ID)
  })

  it("shows only the caller to a department viewer with no configured department", async () => {
    access.signIn(principal({ userId: HUMAN_USER_ID, flags: { view_department_usage: true } }))
    const res = await GET(listEvent("?includeServiceAccounts=true"))
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: Array<{ id: string }> }
    expect(body.data.map((u) => u.id)).toEqual([HUMAN_USER_ID])
  })

  it("does not narrow the directory for role managers", async () => {
    access.signIn(principal({ flags: { manage_roles: true } }))
    const res = await GET(listEvent("?includeServiceAccounts=true"))
    const body = (await res.json()) as { data: Array<{ id: string }> }
    expect(body.data).toHaveLength(2)
    expect(membershipLookups).toHaveLength(0)
  })

  it("pages by cursor and ends with a null nextCursor", async () => {
    const first = (await (await GET(listEvent("?includeServiceAccounts=true&limit=1"))).json()) as {
      data: Array<{ id: string }>
      nextCursor: string | null
    }
    expect(first.data).toHaveLength(1)
    expect(first.nextCursor).toEqual(expect.any(String))
    const second = (await (
      await GET(listEvent(`?includeServiceAccounts=true&limit=1&cursor=${first.nextCursor}`))
    ).json()) as { data: Array<{ id: string }>; nextCursor: string | null }
    expect(second.data).toHaveLength(1)
    expect(second.data[0]!.id).not.toBe(first.data[0]!.id)
    expect(second.nextCursor).toBeNull()
  })

  it.each([["?limit=0"], ["?limit=501"], ["?offset=10"], ["?cursor=not%20a%20cursor"], ["?cursor=eyJ2IjoxfQ"]])(
    "refuses %s with 400",
    async (query) => {
      expect((await GET(listEvent(query))).status).toBe(400)
    },
  )
})
