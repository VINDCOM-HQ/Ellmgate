import { beforeEach, describe, expect, it, mock } from "bun:test"
import type { AuthContext } from "./auth"

const TENANT_ID = "a0000000-0000-1000-8000-000000000001"

const state = {
  roles: [] as Array<{ permissions: Record<string, unknown> }>,
  delegated: false,
}

function caller(): AuthContext {
  return {
    tenantId: TENANT_ID,
    userId: "user-1",
    email: "person@example.test",
    roles: [],
    session: null,
    ...(state.delegated ? { delegation: { botHostId: "bot", actorUserId: "user-1" } as never } : {}),
  }
}

mock.module("#lib/server/auth.ts", () => ({ requireAuth: async () => caller() }))
mock.module("#lib/server/subject-role-resolution.ts", () => ({
  matchRolesForTenantSubject: async () => state.roles,
}))
mock.module("#lib/server/role-subject.ts", () => ({ roleSubjectOf: () => "subject-1" }))
mock.module("#lib/server/department-utils.ts", () => ({
  getDepartmentById: async () => null,
  getDepartmentSubtreeIds: async () => [],
}))
mock.module("#db", () => ({
  db: () => ({
    select() {
      const builder = { from: () => builder, where: async () => [] }
      return builder
    },
  }),
}))

const { getMergedPermissionFlags, requireAnyPermission, requirePermission } = await import("./department-auth")

const request = () => new Request("https://console.example.test/api/v1/departments", { method: "GET" })

async function refusal(run: () => Promise<unknown>): Promise<{ status: number; code?: string }> {
  try {
    await run()
    return { status: 200 }
  } catch (error) {
    const refused = error as { status: number; code?: string }
    return { status: refused.status, code: refused.code }
  }
}

beforeEach(() => {
  state.roles = []
  state.delegated = false
})

describe("requirePermission and requireAnyPermission", () => {
  it("allow a console user holding the permission", async () => {
    state.roles = [{ permissions: { console_access: true, manage_departments: true } }]
    expect(await refusal(() => requirePermission(request(), "manage_departments"))).toEqual({ status: 200 })
    expect(await refusal(() => requireAnyPermission(request(), ["manage_departments"]))).toEqual({ status: 200 })
  })

  it("refuse a caller whose roles carry the permission but not console_access", async () => {
    state.roles = [{ permissions: { manage_departments: true, view_all_usage: true } }]
    expect(await refusal(() => requirePermission(request(), "manage_departments"))).toEqual({
      status: 403,
      code: "console_access_required",
    })
    expect(await refusal(() => requireAnyPermission(request(), ["view_all_usage"]))).toEqual({
      status: 403,
      code: "console_access_required",
    })
  })

  it("refuse a caller holding none of the permissions", async () => {
    state.roles = [{ permissions: { console_access: true } }]
    expect(await refusal(() => requireAnyPermission(request(), ["manage_departments"]))).toEqual({
      status: 403,
      code: "forbidden",
    })
  })

  it("refuse delegated bot bearer tokens", async () => {
    state.delegated = true
    state.roles = [{ permissions: { console_access: true, manage_departments: true } }]
    expect(await refusal(() => requirePermission(request(), "manage_departments"))).toEqual({ status: 401 })
    expect(await refusal(() => requireAnyPermission(request(), ["manage_departments"]))).toEqual({ status: 401 })
  })
})

describe("getMergedPermissionFlags", () => {
  it("drops console permissions for a caller without console_access", async () => {
    state.roles = [{ permissions: { manage_platform: true, use_agent: true } }]
    expect(await getMergedPermissionFlags(caller())).toEqual({ use_agent: true })
  })

  it("keeps them for a console user", async () => {
    state.roles = [{ permissions: { console_access: true, manage_platform: true } }]
    expect(await getMergedPermissionFlags(caller())).toEqual({ console_access: true, manage_platform: true })
  })
})
