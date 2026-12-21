import { describe, it, expect, mock, beforeEach } from "bun:test"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import type { SQL } from "drizzle-orm"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  principal,
  routeEvent,
  rowMatches,
} from "#lib/server/route-access.test-fixture.ts"
import { ApiError, validationError } from "#lib/server/api-utils.ts"
import type { AssignmentPlan, ExistingAssignment } from "#lib/server/role-subject-assignment-admin.ts"
import { GLOBAL_ADMINISTRATOR_PERMISSIONS } from "#lib/built-in-roles.ts"
import * as actualLicenseFeatures from "#lib/server/license-features.ts"
import * as actualIdentityProviderLicence from "#lib/server/identity-provider-licence.ts"
import { License } from "@vindcom/platform-core/schemas/license"
import { featureAccessMessage } from "@vindcom/platform-core/schemas/license-access"
import { licenseFeatureRequired } from "@vindcom/platform-core/http/license-refusal"
import { communityLicenceContext } from "#lib/enterprise-nav-gates.test-fixture.ts"

const ROLE_ID = "c1000000-0000-4000-8000-000000000001"
const ADMIN_ROLE_ID = "c1000000-0000-4000-8000-000000000002"
const FOREIGN_ROLE_ID = "c9000000-0000-4000-8000-000000000009"
const DEVELOPER_ROLE_ID = "c1000000-0000-4000-8000-000000000003"
const USER_A = "d1000000-0000-4000-8000-000000000001"
const USER_B = "d1000000-0000-4000-8000-000000000002"
const FOREIGN_USER = "d9000000-0000-4000-8000-000000000009"
const POLICY = { maxEffort: "medium", defaultEffort: "low", allowAuto: false }

const access = createAccessSimulator()

type Row = Record<string, unknown>

const state: {
  roles: Row[]
  assignments: Map<string, ExistingAssignment[]>
  applied: Array<{ roleId: string; plan: AssignmentPlan; assignedBy: string }>
  inserted: Row[]
  updated: Row[]
  published: string[]
  audited: number
  insertError: unknown
} = {
  roles: [],
  assignments: new Map(),
  applied: [],
  inserted: [],
  updated: [],
  published: [],
  audited: 0,
  insertError: null,
}

const directory: Record<string, { tenantId: string; subjectId: string; assignable: boolean }> = {
  [USER_A]: { tenantId: HOME_TENANT_ID, subjectId: "local:a@corp.example", assignable: true },
  [USER_B]: { tenantId: HOME_TENANT_ID, subjectId: "oidc-sub-b", assignable: true },
  [FOREIGN_USER]: { tenantId: FOREIGN_TENANT_ID, subjectId: "foreign-sub", assignable: true },
}

const licence: { tier: "enterprise" | "community"; checks: string[] } = { tier: "enterprise", checks: [] }
const community = communityLicenceContext()

mock.module("#lib/server/identity-provider-licence.ts", () => ({
  ...actualIdentityProviderLicence,
  requireIdentityProviderLicence: async () => {
    const feature: License.FeatureFlagKey = "oidcSso"
    licence.checks.push(feature)
    if (licence.tier === "enterprise") return
    const message = featureAccessMessage(actualLicenseFeatures.getFeatureAccess(community, feature))
    if (message) throw licenseFeatureRequired(message, feature)
  },
}))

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
}))

const auditDetails: Array<Record<string, unknown> | undefined> = []
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (
    _auth: unknown,
    _request: Request,
    _status: number,
    options?: { details?: Record<string, unknown> },
  ) => {
    state.audited += 1
    auditDetails.push(options?.details)
  },
}))
mock.module("#lib/server/config-publisher.ts", () => ({
  ConfigPublisher: {
    publishConfigChanged: (tenantId: string, scope: string) => {
      state.published.push(`${tenantId}:${scope}`)
    },
  },
}))

import * as __actualAssignments from "#lib/server/role-subject-assignment-admin.ts"
mock.module("#lib/server/role-subject-assignment-admin.ts", () => ({
  ...__actualAssignments,
  resolveAssignableSubjects: async (_executor: unknown, tenantId: string, userIds: readonly string[]) => {
    const resolved = userIds.map((id) => ({ id, entry: directory[id] }))
    if (resolved.some(({ entry }) => !entry || entry.tenantId !== tenantId || !entry.assignable)) {
      throw validationError("assignedUserIds", "One or more selected users can't be given this role.")
    }
    return resolved.map(({ id, entry }) => ({
      userId: id,
      subjectId: entry!.subjectId,
      displayName: id,
      email: `${id}@corp.example`,
    }))
  },
  loadRoleAssignmentRows: async (_executor: unknown, _tenantId: string, roleId: string) =>
    state.assignments.get(roleId) ?? [],
  applyAssignmentPlan: async (
    _executor: unknown,
    input: { roleId: string; plan: AssignmentPlan; assignedBy: string },
  ) => {
    state.applied.push({ roleId: input.roleId, plan: input.plan, assignedBy: input.assignedBy })
  },
  countActiveAssigneesByRole: async () => new Map<string, number>(),
}))

function fakeDb() {
  return {
    select: () => ({
      from: () => ({
        where: (condition: SQL) => {
          const matches = state.roles.filter((row) => rowMatches(row, condition))
          return Object.assign(Promise.resolve(matches), { limit: () => Promise.resolve(matches) })
        },
      }),
    }),
    insert: () => ({
      values: (values: Row) => ({
        returning: async () => {
          if (state.insertError) throw state.insertError
          const row = { id: ROLE_ID, ...values }
          state.inserted.push(row)
          return [row]
        },
      }),
    }),
    update: () => ({
      set: (values: Row) => ({
        where: (condition: SQL) => ({
          returning: async () => {
            const target = state.roles.find((row) => rowMatches(row, condition))
            if (!target) return []
            state.updated.push(values)
            return [{ ...target, ...values }]
          },
        }),
      }),
    }),
    execute: async () => [{ locked: true }],
    transaction: async <T>(work: (tx: unknown) => Promise<T>): Promise<T> => work(fakeDb()),
  }
}

mock.module("#db", () => ({ db: () => fakeDb() }))

const list = await import("./+server")
const detail = await import("./[id]/+server")

function jsonEvent(url: string, method: string, body: unknown, params: Record<string, string> = {}) {
  const event = routeEvent(
    url,
    { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    params,
  )
  return event
}

const createEvent = (body: unknown) => jsonEvent("http://localhost/api/v1/roles", "POST", body)
const updateEvent = (id: string, body: unknown) =>
  jsonEvent(`http://localhost/api/v1/roles/${id}`, "PATCH", body, { id })

async function errorOf(response: Response): Promise<string> {
  return ((await response.json()) as { error: { code: string } }).error.code
}

async function issuePathOf(response: Response): Promise<string | undefined> {
  const body = (await response.json()) as { error: { details?: { issues?: Array<{ path: string }> } } }
  return body.error.details?.issues?.[0]?.path
}

beforeEach(() => {
  access.signIn(adminPrincipal())
  state.roles = [
    {
      id: ROLE_ID,
      tenantId: HOME_TENANT_ID,
      name: "Reviewers",
      entraGroupIds: [],
      idpGroupIds: [],
      permissions: { view_fleet: true, effortPolicy: POLICY },
      applicability: "explicit_subjects",
      isSystem: false,
    },
    {
      id: ADMIN_ROLE_ID,
      tenantId: HOME_TENANT_ID,
      name: "Global Administrator",
      entraGroupIds: [],
      idpGroupIds: [],
      permissions: { ...GLOBAL_ADMINISTRATOR_PERMISSIONS },
      applicability: "explicit_subjects",
      isSystem: true,
    },
    {
      id: DEVELOPER_ROLE_ID,
      tenantId: HOME_TENANT_ID,
      name: "Developer",
      entraGroupIds: [],
      idpGroupIds: [],
      permissions: { use_agent: true, use_tools: true },
      applicability: "tenant_default",
      isSystem: true,
    },
    {
      id: FOREIGN_ROLE_ID,
      tenantId: FOREIGN_TENANT_ID,
      name: "Foreign",
      entraGroupIds: [],
      idpGroupIds: [],
      permissions: {},
      applicability: "tenant_default",
      isSystem: false,
    },
  ]
  state.assignments = new Map([
    [ROLE_ID, [{ id: "a1", subjectId: "local:a@corp.example", status: "active" }]],
    [ADMIN_ROLE_ID, [{ id: "a2", subjectId: "local:a@corp.example", status: "active" }]],
  ])
  state.applied = []
  state.inserted = []
  state.updated = []
  state.published = []
  state.audited = 0
  auditDetails.length = 0
  state.insertError = null
  licence.tier = "enterprise"
  licence.checks = []
})

describe("POST /api/v1/roles", () => {
  it("returns 401 when unauthenticated and 403 for a non-admin", async () => {
    access.signOut()
    expect((await list.POST(createEvent({ name: "R" }))).status).toBe(401)
    access.signIn(principal({ flags: { manage_roles: true } }))
    expect((await list.POST(createEvent({ name: "R" }))).status).toBe(403)
  })

  it("rejects the legacy payload with isSystem and nested permission objects", async () => {
    const response = await list.POST(
      createEvent({
        name: "R",
        isSystem: true,
        permissions: { tools: { bash: "deny" } },
        applicability: "tenant_default",
      }),
    )
    expect(response.status).toBe(400)
  })

  it("creates an everyone role with flags and the effort policy stored together", async () => {
    const response = await list.POST(
      createEvent({ name: "Everyone", applicability: "tenant_default", permissions: {}, effortPolicy: POLICY }),
    )
    expect(response.status).toBe(201)
    expect(state.inserted[0]).toMatchObject({
      tenantId: HOME_TENANT_ID,
      applicability: "tenant_default",
      isSystem: false,
      permissions: { effortPolicy: POLICY },
    })
    expect(state.applied).toEqual([])
    expect(state.published).toEqual([`${HOME_TENANT_ID}:roles`])
    expect(state.audited).toBe(1)
  })

  it("creates a specific-users role and assigns the users' subject IDs in the same transaction", async () => {
    const response = await list.POST(
      createEvent({ name: "Pickers", applicability: "explicit_subjects", assignedUserIds: [USER_A, USER_B] }),
    )
    expect(response.status).toBe(201)
    expect(state.applied).toHaveLength(1)
    expect(state.applied[0]!.plan.insert).toEqual(["local:a@corp.example", "oidc-sub-b"])
    expect(state.applied[0]!.assignedBy).toBe(adminPrincipal().userId)
  })

  it("rejects a specific-users role without users", async () => {
    const response = await list.POST(createEvent({ name: "Empty", applicability: "explicit_subjects" }))
    expect(response.status).toBe(400)
    expect(await errorOf(response)).toBe("explicit_subjects_requires_subjects")
    expect(state.inserted).toEqual([])
  })

  it("rejects a foreign-tenant user ID", async () => {
    const response = await list.POST(
      createEvent({ name: "X", applicability: "explicit_subjects", assignedUserIds: [FOREIGN_USER] }),
    )
    expect(response.status).toBe(400)
    expect(await issuePathOf(response)).toBe("assignedUserIds")
    expect(state.inserted).toEqual([])
  })

  it("rejects users for a role that applies to everyone", async () => {
    const response = await list.POST(
      createEvent({ name: "X", applicability: "tenant_default", assignedUserIds: [USER_A] }),
    )
    expect(response.status).toBe(400)
    expect(await issuePathOf(response)).toBe("applicability")
  })

  it("refuses an administrator role that applies to everyone", async () => {
    const response = await list.POST(
      createEvent({ name: "X", applicability: "tenant_default", permissions: { manage_roles: true } }),
    )
    expect(response.status).toBe(400)
    expect(await errorOf(response)).toBe("privileged_tenant_default_forbidden")
  })

  it("maps a duplicate role name to 409", async () => {
    state.insertError = { code: "23505" }
    const response = await list.POST(createEvent({ name: "Reviewers", applicability: "tenant_default" }))
    expect(response.status).toBe(409)
    expect(await errorOf(response)).toBe("role_name_taken")
  })
})

describe("PATCH /api/v1/roles/[id]", () => {
  it("returns 401, 403 and 400 for a non-UUID id", async () => {
    access.signOut()
    expect((await detail.PATCH(updateEvent(ROLE_ID, { name: "R" }))).status).toBe(401)
    access.signIn(principal({ flags: { manage_roles: true } }))
    expect((await detail.PATCH(updateEvent(ROLE_ID, { name: "R" }))).status).toBe(403)
    access.signIn(adminPrincipal())
    expect((await detail.PATCH(updateEvent("admin", { name: "R" }))).status).toBe(400)
  })

  it("returns 404 for a foreign-tenant role", async () => {
    const response = await detail.PATCH(updateEvent(FOREIGN_ROLE_ID, { name: "Mine now" }))
    expect(response.status).toBe(404)
    expect(state.updated).toEqual([])
  })

  it("switches to specific users and writes the assignments in the same request", async () => {
    state.roles = state.roles.map((row) =>
      row.id === ROLE_ID ? { ...row, applicability: "tenant_default", permissions: {} } : row,
    )
    state.assignments = new Map()
    const response = await detail.PATCH(
      updateEvent(ROLE_ID, { applicability: "explicit_subjects", assignedUserIds: [USER_B] }),
    )
    expect(response.status).toBe(200)
    expect(state.applied[0]!.plan.insert).toEqual(["oidc-sub-b"])
    expect(state.updated[0]).toMatchObject({ applicability: "explicit_subjects" })
  })

  it("replaces the assignment set, revoking removed users", async () => {
    const response = await detail.PATCH(updateEvent(ROLE_ID, { assignedUserIds: [USER_B] }))
    expect(response.status).toBe(200)
    expect(state.applied[0]!.plan).toMatchObject({ insert: ["oidc-sub-b"], revoke: ["a1"] })
    expect(auditDetails).toEqual([
      {
        applicability: "explicit_subjects",
        assignments: { assignedUserIds: [USER_B], added: 1, revoked: 1 },
        change: { v: 1, fields: ["assignedUserIds"], masked: [] },
      },
    ])
  })

  it("keeps the stored effort policy when only flags change and clears it on null", async () => {
    await detail.PATCH(updateEvent(ROLE_ID, { permissions: { view_audit_trail: true } }))
    expect(state.updated[0]!.permissions).toEqual({ view_audit_trail: true, effortPolicy: POLICY })
    expect(auditDetails[0]).toMatchObject({
      change: { v: 1, fields: ["permissions.view_fleet", "permissions.view_audit_trail"], masked: [] },
    })
    await detail.PATCH(updateEvent(ROLE_ID, { effortPolicy: null }))
    expect(state.updated[1]!.permissions).toEqual({ view_fleet: true })
  })

  it("refuses to remove the last user from the Global Administrator role", async () => {
    const response = await detail.PATCH(updateEvent(ADMIN_ROLE_ID, { assignedUserIds: [] }))
    expect(response.status).toBe(409)
    expect(await errorOf(response)).toBe("admin_role_requires_assignment")
    expect(state.applied).toEqual([])
  })

  it("lets the Global Administrator role swap its users", async () => {
    const response = await detail.PATCH(updateEvent(ADMIN_ROLE_ID, { assignedUserIds: [USER_B] }))
    expect(response.status).toBe(200)
  })

  it("rejects isSystem in the body", async () => {
    expect((await detail.PATCH(updateEvent(ROLE_ID, { isSystem: true }))).status).toBe(400)
  })
})

describe("who may change which roles", () => {
  const userAdministrator = () =>
    principal({ flags: { console_access: true, manage_users: true, manage_role_assignments: true } })

  it("lets a User Administrator create an end-user role", async () => {
    access.signIn(userAdministrator())
    const response = await list.POST(createEvent({ name: "Analysts", applicability: "tenant_default" }))
    expect(response.status).toBe(201)
  })

  it("refuses a User Administrator creating a role with console permissions, and audits it", async () => {
    access.signIn(userAdministrator())
    const response = await list.POST(
      createEvent({
        name: "Shadow admins",
        applicability: "explicit_groups",
        idpGroupIds: ["g"],
        permissions: { console_access: true },
      }),
    )
    expect(response.status).toBe(403)
    expect(await errorOf(response)).toBe("admin_role_change_forbidden")
    expect(state.inserted).toEqual([])
    expect(state.audited).toBe(1)
  })

  it("refuses a User Administrator assigning themselves the Global Administrator role", async () => {
    access.signIn(userAdministrator())
    const response = await detail.PATCH(updateEvent(ADMIN_ROLE_ID, { assignedUserIds: [USER_A, USER_B] }))
    expect(response.status).toBe(403)
    expect(await errorOf(response)).toBe("admin_role_change_forbidden")
    expect(state.applied).toEqual([])
  })

  it("refuses a User Administrator granting console permissions to an end-user role", async () => {
    access.signIn(userAdministrator())
    const response = await detail.PATCH(updateEvent(ROLE_ID, { permissions: { view_configuration: true } }))
    expect(response.status).toBe(403)
    expect(await errorOf(response)).toBe("admin_role_change_forbidden")
  })

  it("refuses a User Administrator deleting a role with console permissions", async () => {
    access.signIn(userAdministrator())
    state.roles = state.roles.map((row) =>
      row.id === ROLE_ID ? { ...row, permissions: { console_access: true, view_fleet: true } } : row,
    )
    const response = await detail.DELETE(
      jsonEvent(`http://localhost/api/v1/roles/${ROLE_ID}`, "DELETE", {}, { id: ROLE_ID }),
    )
    expect(response.status).toBe(403)
    expect(await errorOf(response)).toBe("admin_role_change_forbidden")
  })

  it("refuses holders of view or security permissions entirely", async () => {
    access.signIn(principal({ flags: { console_access: true, view_configuration: true, manage_security: true } }))
    expect((await list.POST(createEvent({ name: "R" }))).status).toBe(403)
    expect((await detail.PATCH(updateEvent(ROLE_ID, { name: "R" }))).status).toBe(403)
  })

  it("lets a Global Administrator assign the Global Administrator role", async () => {
    const response = await detail.PATCH(updateEvent(ADMIN_ROLE_ID, { assignedUserIds: [USER_A, USER_B] }))
    expect(response.status).toBe(200)
  })

  it("refuses a User Administrator changing who the built-in Developer role applies to, and audits it", async () => {
    access.signIn(userAdministrator())
    const narrowed = await detail.PATCH(
      updateEvent(DEVELOPER_ROLE_ID, { applicability: "explicit_subjects", assignedUserIds: [USER_A] }),
    )
    expect(narrowed.status).toBe(403)
    expect(await errorOf(narrowed)).toBe("built_in_role_membership_forbidden")
    const grouped = await detail.PATCH(
      updateEvent(DEVELOPER_ROLE_ID, { applicability: "explicit_groups", idpGroupIds: ["engineering"] }),
    )
    expect(grouped.status).toBe(403)
    expect(state.updated).toEqual([])
    expect(state.applied).toEqual([])
    expect(state.audited).toBe(2)
  })

  it("lets a User Administrator change only the effort policy of a built-in end-user role", async () => {
    access.signIn(userAdministrator())
    const response = await detail.PATCH(updateEvent(DEVELOPER_ROLE_ID, { effortPolicy: POLICY }))
    expect(response.status).toBe(200)
  })

  it("lets a Global Administrator change who the built-in Developer role applies to", async () => {
    const response = await detail.PATCH(
      updateEvent(DEVELOPER_ROLE_ID, { applicability: "explicit_subjects", assignedUserIds: [USER_A] }),
    )
    expect(response.status).toBe(200)
    expect(state.applied).toHaveLength(1)
  })

  it("keeps built-in roles' names and permissions fixed even for a Global Administrator", async () => {
    const renamed = await detail.PATCH(updateEvent(ADMIN_ROLE_ID, { name: "Root" }))
    expect(renamed.status).toBe(403)
    expect(await errorOf(renamed)).toBe("system_role_read_only")
    const narrowed = await detail.PATCH(updateEvent(ADMIN_ROLE_ID, { permissions: { console_access: true } }))
    expect(narrowed.status).toBe(403)
    expect(await errorOf(narrowed)).toBe("system_role_read_only")
    expect(state.updated).toEqual([])
  })

  it("accepts a built-in role's own permissions sent back unchanged", async () => {
    const response = await detail.PATCH(
      updateEvent(ADMIN_ROLE_ID, {
        name: "Global Administrator",
        permissions: { ...GLOBAL_ADMINISTRATOR_PERMISSIONS },
      }),
    )
    expect(response.status).toBe(200)
  })
})

describe("/api/v1/roles CSRF guard", () => {
  it("requires a CSRF token for POST", () => {
    expect(requiresCsrfCheck("/api/v1/roles", "POST")).toBe(true)
  })
})

describe("identity provider groups on roles need the Enterprise identity provider licence", () => {
  const OWNER_ADMIN_ROLE_ID = "c1000000-0000-4000-8000-000000000004"
  const GROUP_ROLE_ID = "c1000000-0000-4000-8000-000000000005"

  async function expectLicenceRefusal(response: Response): Promise<void> {
    expect(response.status).toBe(403)
    const body = (await response.json()) as { error: { code: string; details?: Record<string, unknown> } }
    expect(body.error.code).toBe("license_required")
    expect(body.error.details).toEqual({ requirement: "feature", feature: "oidcSso" })
  }

  beforeEach(() => {
    licence.tier = "community"
    state.roles = [
      ...state.roles.filter((row) => row.id !== ADMIN_ROLE_ID),
      {
        id: OWNER_ADMIN_ROLE_ID,
        tenantId: HOME_TENANT_ID,
        name: "Global Administrator",
        entraGroupIds: ["local_admin_group"],
        idpGroupIds: ["local_admin_group"],
        permissions: { ...GLOBAL_ADMINISTRATOR_PERMISSIONS },
        applicability: "explicit_groups",
        isSystem: true,
      },
      {
        id: GROUP_ROLE_ID,
        tenantId: HOME_TENANT_ID,
        name: "Legacy group role",
        entraGroupIds: [],
        idpGroupIds: ["legacy-group"],
        permissions: { use_agent: true },
        applicability: "explicit_groups",
        isSystem: false,
      },
    ]
  })

  it("refuses creating a group-scoped role in Community and writes nothing", async () => {
    await expectLicenceRefusal(
      await list.POST(createEvent({ name: "Engineers", applicability: "explicit_groups", idpGroupIds: ["eng"] })),
    )
    expect(state.inserted).toEqual([])
    expect(licence.checks).toEqual(["oidcSso"])
  })

  it("answers the friendly 400 before the licence refusal when a group role names no groups", async () => {
    const created = await list.POST(createEvent({ name: "Engineers", applicability: "explicit_groups" }))
    expect(created.status).toBe(400)
    expect(await errorOf(created)).toBe("explicit_groups_requires_groups")
    const edited = await detail.PATCH(updateEvent(ROLE_ID, { applicability: "explicit_groups", idpGroupIds: [] }))
    expect(edited.status).toBe(400)
    expect(await errorOf(edited)).toBe("explicit_groups_requires_groups")
    expect(licence.checks).toEqual([])
    expect(state.inserted).toEqual([])
    expect(state.updated).toEqual([])
  })

  it("refuses group IDs on a new role in Community even when it does not apply to groups", async () => {
    await expectLicenceRefusal(
      await list.POST(
        createEvent({
          name: "Pickers",
          applicability: "explicit_subjects",
          idpGroupIds: ["local_admin_group"],
          assignedUserIds: [USER_A],
        }),
      ),
    )
    expect(state.inserted).toEqual([])
  })

  it("creates a specific-users role in Community without a licence check", async () => {
    const response = await list.POST(
      createEvent({ name: "Pickers", applicability: "explicit_subjects", assignedUserIds: [USER_A] }),
    )
    expect(response.status).toBe(201)
    expect(licence.checks).toEqual([])
  })

  it("creates a group-scoped role with the Enterprise licence", async () => {
    licence.tier = "enterprise"
    const response = await list.POST(
      createEvent({ name: "Engineers", applicability: "explicit_groups", idpGroupIds: ["eng"] }),
    )
    expect(response.status).toBe(201)
    expect(state.inserted[0]).toMatchObject({ applicability: "explicit_groups", idpGroupIds: ["eng"] })
  })

  it("refuses switching a role to groups or adding a group in Community", async () => {
    await expectLicenceRefusal(
      await detail.PATCH(updateEvent(ROLE_ID, { applicability: "explicit_groups", idpGroupIds: ["eng"] })),
    )
    await expectLicenceRefusal(
      await detail.PATCH(updateEvent(GROUP_ROLE_ID, { idpGroupIds: ["legacy-group", "local_admin_group"] })),
    )
    await expectLicenceRefusal(
      await detail.PATCH(updateEvent(OWNER_ADMIN_ROLE_ID, { idpGroupIds: ["local_admin_group", "eng"] })),
    )
    expect(state.updated).toEqual([])
  })

  it("keeps editing a role that already applies to groups when its groups do not grow", async () => {
    const renamed = await detail.PATCH(
      updateEvent(GROUP_ROLE_ID, {
        name: "Renamed group role",
        applicability: "explicit_groups",
        idpGroupIds: ["legacy-group"],
        permissions: { use_agent: true, use_tools: true },
      }),
    )
    expect(renamed.status).toBe(200)
    expect(licence.checks).toEqual([])
  })

  it("lets a role move away from groups in Community", async () => {
    const response = await detail.PATCH(
      updateEvent(GROUP_ROLE_ID, { applicability: "explicit_subjects", idpGroupIds: [], assignedUserIds: [USER_A] }),
    )
    expect(response.status).toBe(200)
    expect(state.updated[0]).toMatchObject({ applicability: "explicit_subjects", idpGroupIds: [] })
    expect(licence.checks).toEqual([])
  })

  it("keeps the built-in Global Administrator's owner group binding editable in Community", async () => {
    const unchanged = await detail.PATCH(
      updateEvent(OWNER_ADMIN_ROLE_ID, {
        name: "Global Administrator",
        applicability: "explicit_groups",
        idpGroupIds: ["local_admin_group"],
        permissions: { ...GLOBAL_ADMINISTRATOR_PERMISSIONS },
        effortPolicy: POLICY,
      }),
    )
    expect(unchanged.status).toBe(200)
    state.roles = state.roles.map((row) =>
      row.id === OWNER_ADMIN_ROLE_ID
        ? { ...row, applicability: "explicit_subjects", idpGroupIds: [], entraGroupIds: [] }
        : row,
    )
    state.assignments = new Map([
      [OWNER_ADMIN_ROLE_ID, [{ id: "a3", subjectId: "local:a@corp.example", status: "active" }]],
    ])
    const restored = await detail.PATCH(
      updateEvent(OWNER_ADMIN_ROLE_ID, { applicability: "explicit_groups", idpGroupIds: ["local_admin_group"] }),
    )
    expect(restored.status).toBe(200)
    expect(licence.checks).toEqual([])
  })

  it("lets an Enterprise deployment add groups to a role", async () => {
    licence.tier = "enterprise"
    const response = await detail.PATCH(updateEvent(GROUP_ROLE_ID, { idpGroupIds: ["legacy-group", "eng"] }))
    expect(response.status).toBe(200)
    expect(licence.checks).toEqual(["oidcSso"])
  })
})

describe("role groups are written only to idpGroupIds", () => {
  const LEGACY_ROLE_ID = "c1000000-0000-4000-8000-000000000006"
  const LEGACY_GROUP = "e1000000-0000-4000-8000-000000000001"

  beforeEach(() => {
    licence.tier = "community"
    state.roles = [
      ...state.roles,
      {
        id: LEGACY_ROLE_ID,
        tenantId: HOME_TENANT_ID,
        name: "Legacy entra role",
        entraGroupIds: [LEGACY_GROUP],
        idpGroupIds: [],
        permissions: { use_agent: true },
        applicability: "explicit_groups",
        isSystem: false,
      },
    ]
  })

  it("rejects entraGroupIds on create and on edit", async () => {
    licence.tier = "enterprise"
    const created = await list.POST(
      createEvent({ name: "Engineers", applicability: "explicit_groups", entraGroupIds: [LEGACY_GROUP] }),
    )
    expect(created.status).toBe(400)
    const edited = await detail.PATCH(updateEvent(LEGACY_ROLE_ID, { entraGroupIds: [LEGACY_GROUP] }))
    expect(edited.status).toBe(400)
    expect(state.inserted).toEqual([])
    expect(state.updated).toEqual([])
  })

  it("stores every group of a new role in idpGroupIds and none in entraGroupIds", async () => {
    licence.tier = "enterprise"
    const response = await list.POST(
      createEvent({ name: "Engineers", applicability: "explicit_groups", idpGroupIds: [LEGACY_GROUP, "okta-eng"] }),
    )
    expect(response.status).toBe(201)
    expect(state.inserted[0]).toMatchObject({ idpGroupIds: [LEGACY_GROUP, "okta-eng"] })
    expect(state.inserted[0]).not.toHaveProperty("entraGroupIds")
  })

  it("keeps a legacy role's groups when the edit sends them back as idpGroupIds, and clears the legacy list", async () => {
    const response = await detail.PATCH(
      updateEvent(LEGACY_ROLE_ID, { name: "Renamed legacy role", idpGroupIds: [LEGACY_GROUP] }),
    )
    expect(response.status).toBe(200)
    expect(state.updated[0]).toMatchObject({ idpGroupIds: [LEGACY_GROUP], entraGroupIds: [] })
    expect(licence.checks).toEqual([])
  })

  it("does not let a legacy group list come back once the role's groups are removed", async () => {
    const response = await detail.PATCH(
      updateEvent(LEGACY_ROLE_ID, { applicability: "explicit_subjects", idpGroupIds: [], assignedUserIds: [USER_A] }),
    )
    expect(response.status).toBe(200)
    expect(state.updated[0]).toMatchObject({ applicability: "explicit_subjects", idpGroupIds: [], entraGroupIds: [] })
  })

  it("leaves both lists alone when an edit does not touch groups", async () => {
    const response = await detail.PATCH(updateEvent(LEGACY_ROLE_ID, { name: "Renamed legacy role" }))
    expect(response.status).toBe(200)
    expect(state.updated[0]).not.toHaveProperty("idpGroupIds")
    expect(state.updated[0]).not.toHaveProperty("entraGroupIds")
  })
})

describe("new role defaults", () => {
  it("applies a new role to specific users when no applicability is given", async () => {
    const response = await list.POST(createEvent({ name: "Pickers", assignedUserIds: [USER_A] }))
    expect(response.status).toBe(201)
    expect(state.inserted[0]).toMatchObject({ applicability: "explicit_subjects" })
    expect(licence.checks).toEqual([])
  })

  it("asks for users, not groups, when a new role names neither", async () => {
    const response = await list.POST(createEvent({ name: "Nobody" }))
    expect(response.status).toBe(400)
    expect(await errorOf(response)).toBe("explicit_subjects_requires_subjects")
  })
})
