import { beforeEach, describe, expect, it, mock } from "bun:test"
import type { AuthContext } from "./auth"

const TENANT_ID = "a0000000-0000-1000-8000-000000000001"
const TARGET_ID = "c0000000-0000-1000-8000-000000000003"

const state = {
  actorFlags: {} as Record<string, boolean>,
  targetRoles: [] as Array<{ permissions: Record<string, unknown> }>,
  target: undefined as Record<string, unknown> | undefined,
  lookups: [] as Array<{ subjectId: string; groups: readonly string[] }>,
  audits: [] as Array<{ status: number; entry: Record<string, unknown> }>,
}

mock.module("./department-auth", () => ({ getMergedPermissionFlags: async () => state.actorFlags }))
mock.module("./subject-role-resolution", () => ({
  loadTenantRolesForSubject: async (input: { subjectId: string; groups: readonly string[] }) => {
    state.lookups.push({ subjectId: input.subjectId, groups: input.groups })
    return state.targetRoles
  },
}))
mock.module("./audit", () => ({
  auditLog: async (_auth: unknown, _request: Request, status: number, entry: Record<string, unknown>) => {
    state.audits.push({ status, entry })
  },
}))
mock.module("#db", () => ({
  db: () => ({
    select() {
      const builder = {
        from: () => builder,
        where: () => builder,
        limit: async () => (state.target ? [state.target] : []),
      }
      return builder
    },
  }),
}))

const { AdminTargetAuthority } = await import("./admin-target-authority")

const auth: AuthContext = {
  tenantId: TENANT_ID,
  userId: "actor",
  email: "actor@example.test",
  roles: [],
  session: null,
}
const request = new Request(`https://console.example.test/api/v1/users/${TARGET_ID}`, { method: "DELETE" })

async function outcome(action: AdminTargetAuthority.Action): Promise<{ status: number; code?: string }> {
  try {
    await AdminTargetAuthority.enforce(auth, request, TARGET_ID, action)
    return { status: 200 }
  } catch (error) {
    const refused = error as { status: number; code?: string }
    return { status: refused.status, code: refused.code }
  }
}

beforeEach(() => {
  state.actorFlags = { console_access: true, manage_users: true }
  state.targetRoles = []
  state.target = { id: TARGET_ID, idpUserId: "local:target@example.test", isOwner: false, idpGroupsSnapshot: ["it"] }
  state.lookups = []
  state.audits = []
})

describe("AdminTargetAuthority.refused", () => {
  it("refuses a user administrator acting on a console user", () => {
    expect(AdminTargetAuthority.refused({ manage_users: true }, true)).toBe(true)
  })

  it("lets a global administrator act on a console user", () => {
    expect(AdminTargetAuthority.refused({ manage_users: true, manage_admin_roles: true }, true)).toBe(false)
  })

  it("lets a user administrator act on an app-only user", () => {
    expect(AdminTargetAuthority.refused({ manage_users: true }, false)).toBe(false)
  })
})

describe("AdminTargetAuthority.enforce", () => {
  it.each(["suspend", "restore", "disable", "enable", "delete"] as const)(
    "refuses to %s a Global Administrator without manage_admin_roles, with an audit row",
    async (action) => {
      state.targetRoles = [{ permissions: { console_access: true, manage_admin_roles: true } }]
      expect(await outcome(action)).toEqual({ status: 403, code: AdminTargetAuthority.CODE })
      expect(state.audits).toEqual([
        {
          status: 403,
          entry: {
            resource: "user",
            resourceId: TARGET_ID,
            action: "user.change_refused",
            details: { reason: AdminTargetAuthority.CODE, attempted: action },
          },
        },
      ])
    },
  )

  it("resolves the target's roles from their subject and group snapshot", async () => {
    await outcome("suspend")
    expect(state.lookups).toEqual([{ subjectId: "local:target@example.test", groups: ["it"] }])
  })

  it("drops a reserved group from a non-owner's snapshot and adds it only for the owner", async () => {
    state.target = {
      id: TARGET_ID,
      idpUserId: "idp-target",
      isOwner: false,
      idpGroupsSnapshot: ["it", "local_admin_group", " Local_Admin_Group"],
    }
    await outcome("suspend")
    state.target = { id: TARGET_ID, idpUserId: "local:owner@example.test", isOwner: true, idpGroupsSnapshot: ["it"] }
    await outcome("suspend")
    expect(state.lookups).toEqual([
      { subjectId: "idp-target", groups: ["it"] },
      { subjectId: "local:owner@example.test", groups: ["local_admin_group", "it"] },
    ])
  })

  it("lets a Global Administrator suspend another console user", async () => {
    state.actorFlags = { console_access: true, manage_users: true, manage_admin_roles: true }
    state.targetRoles = [{ permissions: { console_access: true, view_audit_trail: true } }]
    expect(await outcome("suspend")).toEqual({ status: 200 })
    expect(state.audits).toEqual([])
  })

  it("lets a user administrator suspend someone who only uses the apps", async () => {
    state.targetRoles = [{ permissions: { use_agent: true, manage_ai: true } }]
    expect(await outcome("suspend")).toEqual({ status: 200 })
  })

  it("leaves an unknown user to the route's own not-found answer", async () => {
    state.target = undefined
    expect(await outcome("delete")).toEqual({ status: 200 })
    expect(state.lookups).toEqual([])
  })
})
