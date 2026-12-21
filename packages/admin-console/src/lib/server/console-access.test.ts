import { describe, it, expect, mock, beforeEach, afterAll } from "bun:test"

type Role = {
  id: string
  permissions: Record<string, unknown>
  applicability: string
  idpGroupIds: string[]
  entraGroupIds: string[]
  assignedSubjectIds?: string[]
}

let roles: Role[] = []
let roleQueries = 0

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: async () => {
          roleQueries += 1
          return roles
        },
      }),
    }),
  }),
}))

mock.module("./subject-role-resolution", () => ({
  matchRolesForTenantSubject: async (input: { subjectId: string; groups: string[]; roles: Role[] }) => {
    const { roleAppliesToSubject } = await import("@vindcom/platform-core/security/role-matching")
    return input.roles.filter((role) =>
      roleAppliesToSubject(role, { groups: new Set(input.groups), subjectId: input.subjectId }),
    )
  },
}))

const { ConsoleAccess } = await import("./console-access")

afterAll(() => {
  mock.restore()
})

function role(id: string, permissions: Record<string, unknown>, assigned: string[] = [], groups: string[] = []): Role {
  return {
    id,
    permissions,
    applicability: groups.length > 0 ? "explicit_groups" : "explicit_subjects",
    idpGroupIds: groups,
    entraGroupIds: [],
    assignedSubjectIds: assigned,
  }
}

const SUBJECT = { tenantId: "tenant", userId: "local:alex@corp.example", roles: [] as string[] }

describe("ConsoleAccess", () => {
  beforeEach(() => {
    roles = []
    roleQueries = 0
  })

  it("grants the console only for the console_access permission", () => {
    expect(ConsoleAccess.grants({ console_access: true })).toBe(true)
    expect(ConsoleAccess.grants({ console_access: "true" })).toBe(false)
    expect(ConsoleAccess.grants({ admin: true })).toBe(false)
    expect(
      ConsoleAccess.grants({ view_all_usage: true, view_fleet: true, manage_roles: true, view_audit_trail: true }),
    ).toBe(false)
  })

  it("allows a user whose custom role carries console_access", async () => {
    roles = [role("helpdesk", { console_access: true, view_fleet: true }, [SUBJECT.userId])]
    expect(await ConsoleAccess.allowed(SUBJECT)).toBe(true)
  })

  it("refuses a reserved integration identity before matching human roles", async () => {
    const userId = "integration:10000000-0000-4000-8000-000000000001"
    roles = [role("unexpected", { console_access: true }, [userId])]
    expect(await ConsoleAccess.allowed({ ...SUBJECT, userId })).toBe(false)
    expect(roleQueries).toBe(0)
  })

  it("refuses a user whose roles only carry usage, fleet or role-directory permissions", async () => {
    roles = [
      role("usage", { view_all_usage: true, view_department_usage: true, export_chargeback: true }, [SUBJECT.userId]),
      role("fleet", { view_fleet: true }, [SUBJECT.userId]),
      role("directory", { manage_roles: true, manage_policies: true }, [SUBJECT.userId]),
    ]
    expect(await ConsoleAccess.allowed(SUBJECT)).toBe(false)
  })

  it("refuses even full administrator permissions without console_access", async () => {
    roles = [role("legacy-admin", { admin: true }, [SUBJECT.userId])]
    expect(await ConsoleAccess.allowed(SUBJECT)).toBe(false)
  })

  it("merges every role the user holds", async () => {
    roles = [
      role("usage", { view_all_usage: true }, [SUBJECT.userId]),
      role("door", { console_access: true }, [SUBJECT.userId]),
    ]
    expect(await ConsoleAccess.allowed(SUBJECT)).toBe(true)
  })

  it("ignores a console_access role assigned to someone else", async () => {
    roles = [role("door", { console_access: true }, ["local:someone@corp.example"])]
    expect(await ConsoleAccess.allowed(SUBJECT)).toBe(false)
  })

  it("follows role changes: the grant appears and disappears with the role", async () => {
    roles = []
    expect(await ConsoleAccess.allowed(SUBJECT)).toBe(false)
    roles = [role("door", { console_access: true }, [SUBJECT.userId])]
    expect(await ConsoleAccess.allowed(SUBJECT)).toBe(true)
    roles = [role("door", { console_access: false }, [SUBJECT.userId])]
    expect(await ConsoleAccess.allowed(SUBJECT)).toBe(false)
  })

  it("allows an identity provider user through a group-mapped role and refuses one outside the group", async () => {
    roles = [role("it-admins", { console_access: true, admin: true }, [], ["grp-it-admins"])]
    expect(await ConsoleAccess.allowed({ tenantId: "tenant", userId: "idp-sub-1", roles: ["grp-it-admins"] })).toBe(
      true,
    )
    expect(await ConsoleAccess.allowed({ tenantId: "tenant", userId: "idp-sub-2", roles: ["grp-staff"] })).toBe(false)
  })

  it("never lets a tenant-wide role open the console", async () => {
    roles = [{ ...role("everyone", { console_access: true }), applicability: "tenant_default" }]
    expect(await ConsoleAccess.allowed(SUBJECT)).toBe(false)
  })

  it("answers once per request key and never grants access when the lookup fails", async () => {
    roles = [role("door", { console_access: true }, [SUBJECT.userId])]
    const key = {}
    expect(await ConsoleAccess.allowedFor(key, SUBJECT)).toBe(true)
    expect(await ConsoleAccess.allowedFor(key, SUBJECT)).toBe(true)
    expect(roleQueries).toBe(1)
    roles = null as unknown as Role[]
    await expect(ConsoleAccess.allowedFor({}, SUBJECT)).rejects.toThrow()
  })
})
