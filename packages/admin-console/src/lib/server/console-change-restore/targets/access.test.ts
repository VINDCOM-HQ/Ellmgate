import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import * as actualAuth from "../../auth"
import * as actualDepartmentAuth from "../../department-auth"
import * as actualDepartmentUtils from "../../department-utils"
import * as actualLicence from "../../identity-provider-licence"
import * as actualLicenceFeatures from "../../license-features"
import * as actualRolePatch from "../../role-patch"
import * as actualHolders from "../../console-access-holders"
import * as actualDestinations from "../../audit-destinations"
import * as actualActor from "../../actor-user"
import * as actualBudgetAdmin from "../../gateway-budget-policy-admin"
import * as actualBudgetStore from "../../gateway-budget-policy-store"

const TENANT = "a1000000-0000-4000-8000-000000000001"
const ROLE = "b1000000-0000-4000-8000-000000000001"
const DEPARTMENT = "d1000000-0000-4000-8000-000000000001"
const RULE = "e1000000-0000-4000-8000-000000000001"
const LIMIT = "f1000000-0000-4000-8000-000000000001"
const BUDGET = "c1000000-0000-4000-8000-000000000001"

const AUTH = { tenantId: TENANT, userId: "u", email: "admin@example.test", roles: [], session: null }

const state = {
  granted: new Set<string>(),
  idpLicensed: true,
  auditExportLicensed: true,
  rows: [] as Array<Record<string, unknown>>,
  patched: [] as Array<Record<string, unknown>>,
  departmentUpdates: [] as Array<Record<string, unknown>>,
  createdRules: [] as Array<{ input: Record<string, unknown>; id: string | undefined }>,
  destinations: [] as Array<Record<string, unknown>>,
  budgetUpserts: [] as Array<Record<string, unknown>>,
  budgetId: BUDGET,
}

function chain(rows: () => Array<Record<string, unknown>>) {
  const result = {
    for: () => Promise.resolve(rows()),
    limit: () => Promise.resolve(rows()),
    returning: () => Promise.resolve(rows()),
    then: (resolve: (value: Array<Record<string, unknown>>) => unknown) => resolve(rows()),
  }
  return result
}

const fakeDb = {
  select: () => ({ from: () => ({ where: () => chain(() => state.rows) }) }),
  update: () => ({ set: (values: Record<string, unknown>) => ({ where: () => chain(() => [{ ...state.rows[0], ...values }]) }) }),
  insert: () => ({ values: (values: Record<string, unknown>) => chain(() => [values]) }),
}

mock.module("#db", () => ({ db: () => fakeDb, withTenantDbTransaction: async (_t: string, run: (tx: unknown) => unknown) => run(fakeDb) }))

function refusal(permission: string): ApiError {
  return new ApiError(403, `missing ${permission}`, "forbidden")
}

function allowed(required: string | readonly string[]): boolean {
  const list = typeof required === "string" ? [required] : required
  return list.some((permission) => state.granted.has(permission))
}

mock.module("../../auth", () => ({
  ...actualAuth,
  requireRole: async (_request: Request, required: string | readonly string[]) => {
    if (!allowed(required)) throw refusal(String(required))
    return AUTH
  },
  validateCsrf: () => undefined,
}))

mock.module("../../department-auth", () => ({
  ...actualDepartmentAuth,
  requireAnyPermission: async (_request: Request, required: readonly string[]) => {
    if (!allowed(required)) throw refusal(required.join(","))
    return AUTH
  },
}))

mock.module("../../identity-provider-licence", () => ({
  ...actualLicence,
  requireIdentityProviderLicence: async () => {
    if (!state.idpLicensed) throw new ApiError(403, "Enterprise identity provider licence required", "license_required")
  },
}))

mock.module("../../license-features", () => ({
  ...actualLicenceFeatures,
  requireLicenseFeature: async () => {
    if (!state.auditExportLicensed) throw new ApiError(403, "Enterprise licence required", "license_required")
    return { features: {} }
  },
}))

mock.module("../../role-patch", () => ({
  ...actualRolePatch,
  patchRole: async (_tx: unknown, _auth: unknown, _request: Request, roleId: string, body: Record<string, unknown>) => {
    state.patched.push(body)
    const current = { id: roleId, name: "Old", applicability: "explicit_groups" }
    return { current, updated: { ...current, ...body }, plan: null, subjects: null, activeAfter: [] }
  },
  loadRole: async () => ({ id: ROLE, name: "Old" }),
}))

mock.module("../../console-access-holders", () => ({
  ...actualHolders,
  ConsoleAccessHolders: {
    ...actualHolders.ConsoleAccessHolders,
    serialise: async (_tenantId: string, work: (tx: unknown) => Promise<unknown>) => work(fakeDb),
  },
}))

mock.module("../../department-utils", () => ({
  ...actualDepartmentUtils,
  getDepartmentById: async () => ({ id: DEPARTMENT, name: "Ops", status: "active" }),
  updateDepartment: async (_tenantId: string, id: string, update: Record<string, unknown>) => {
    state.departmentUpdates.push(update)
    return { id, ...update }
  },
  getIdpRule: async () => null,
  updateIdpRule: async (_tenantId: string, id: string, change: Record<string, unknown>) => ({ id, ...change }),
  createIdpRule: async (_tenantId: string, input: Record<string, unknown>, id?: string) => {
    state.createdRules.push({ input, id })
    return { id, ...input }
  },
}))

mock.module("../../audit-destinations", () => ({
  ...actualDestinations,
  readAuditDestinations: async () => ({ default: "both", overrides: [], groups: [] }),
  replaceAuditDestinations: async (_tenantId: string, policy: Record<string, unknown>) => {
    state.destinations.push(policy)
    return { before: { default: "both", overrides: [] }, after: policy }
  },
}))

mock.module("../../actor-user", () => ({ ...actualActor, resolveActorUserId: async () => null }))

const BUDGET_ROW = {
  id: BUDGET,
  scopeType: "tenant",
  integrationAccessKeyId: null,
  userId: null,
  roleId: null,
  departmentId: null,
  provider: null,
  model: null,
  periodType: "monthly",
  requestLimit: 100,
  tokenLimit: null,
  estimatedCostLimitMicroCents: null,
  hardLimitEnabled: true,
  enabled: true,
  policyVersion: "v1",
}

mock.module("../../gateway-budget-policy-store", () => ({
  ...actualBudgetStore,
  listGatewayBudgetPoliciesForAdmin: async () => ({ ok: true, empty: false, policyVersion: "v1", policies: [BUDGET_ROW] }),
}))

mock.module("../../gateway-budget-policy-admin", () => ({
  ...actualBudgetAdmin,
  upsertGatewayBudgetPolicy: async (input: Record<string, unknown>) => {
    state.budgetUpserts.push(input)
    return { ok: true, policy: { ...BUDGET_ROW, ...input, id: state.budgetId } }
  },
}))

const { accessRestoreTargets, roleUpdateOf } = await import("./access")

function target(resource: string) {
  const found = accessRestoreTargets.find((entry) => entry.resource === resource)
  if (!found) throw new Error(`no target ${resource}`)
  return found
}

function request(): Request {
  return new Request("http://localhost/api/v1/console-changes/x/restorations", { method: "POST" })
}

async function failure(promise: Promise<unknown>): Promise<{ status: number; code: string | undefined }> {
  try {
    await promise
    return { status: 0, code: undefined }
  } catch (error) {
    const refused = error as { status?: number; code?: string }
    return { status: refused.status ?? -1, code: refused.code }
  }
}

function input(resourceKey: string, values: Record<string, unknown>, current: object | null = {}) {
  return { actor: AUTH, request: request(), resourceKey, values, current }
}

beforeEach(() => {
  Object.assign(state, {
    granted: new Set(["manage_admin_roles", "manage_departments", "manage_usage", "manage_ai", "manage_security"]),
    idpLicensed: true,
    auditExportLicensed: true,
    rows: [],
    patched: [],
    departmentUpdates: [],
    createdRules: [],
    destinations: [],
    budgetUpserts: [],
    budgetId: BUDGET,
  })
})

describe("access restore targets", () => {
  it("covers the access family and names why the rest cannot be restored", () => {
    expect(accessRestoreTargets.map((entry) => entry.resource).sort()).toEqual([
      "audit_destination",
      "department-idp-rules",
      "departments",
      "gateway-budget-policies",
      "gateway-mcp-tool-allowlists",
      "roles",
      "sandbox-policies",
      "token_limit",
    ])
    expect(accessRestoreTargets.every((entry) => entry.secretFields.length === 0)).toBe(true)
  })

  it("restores a role's own settings through the role edit path and keeps its user assignments", async () => {
    const applied = await target("roles").apply(
      input(ROLE, {
        name: "Analysts",
        entraGroupIds: [],
        idpGroupIds: ["analysts"],
        applicability: "explicit_groups",
        permissions: { view_all_usage: true, department_scope_id: DEPARTMENT, effortPolicy: { maxEffort: "high", defaultEffort: "auto", allowAuto: true } },
      }),
    )
    expect(state.patched).toEqual([
      {
        name: "Analysts",
        idpGroupIds: ["analysts"],
        applicability: "explicit_groups",
        permissions: { view_all_usage: true },
        effortPolicy: { maxEffort: "high", defaultEffort: "auto", allowAuto: true },
        departmentScopeId: DEPARTMENT,
        advisorPolicy: null,
      },
    ])
    expect(state.patched[0]).not.toHaveProperty("assignedUserIds")
    expect(applied.details).toEqual({ applicability: "explicit_groups", assignmentsKept: true })
  })

  it("restores the groups of a recorded legacy role through idpGroupIds only", () => {
    expect(roleUpdateOf({ idpGroupIds: [], entraGroupIds: ["local_admin_group"] })).toEqual({
      idpGroupIds: ["local_admin_group"],
    })
    expect(roleUpdateOf({ entraGroupIds: [] })).toEqual({ idpGroupIds: [] })
    expect(roleUpdateOf({ idpGroupIds: ["ops"], entraGroupIds: ["legacy"] })).toEqual({ idpGroupIds: ["ops"] })
    expect(roleUpdateOf({ name: "Analysts" })).toEqual({ name: "Analysts" })
  })

  it("refuses recorded role values the current role schema rejects", async () => {
    expect(() => roleUpdateOf({ permissions: { view_all_usage: "yes" } })).toThrow()
    expect(await failure(target("roles").apply(input(ROLE, { name: "" })))).toEqual({ status: 409, code: "restore_invalid" })
    expect(state.patched).toEqual([])
  })

  it("authorizes each restore exactly like the edit route", async () => {
    state.granted = new Set()
    for (const resource of ["roles", "departments", "department-idp-rules", "token_limit", "gateway-budget-policies", "gateway-mcp-tool-allowlists", "sandbox-policies", "audit_destination"]) {
      expect(await failure(target(resource).authorize(request(), ""))).toEqual({ status: 403, code: "forbidden" })
    }
    state.granted = new Set(["manage_role_assignments"])
    expect(await target("roles").authorize(request(), ROLE)).toEqual(AUTH)
    state.granted = new Set(["manage_departments"])
    state.idpLicensed = false
    expect(await failure(target("department-idp-rules").authorize(request(), RULE))).toEqual({ status: 403, code: "license_required" })
    state.granted = new Set(["manage_security"])
    state.auditExportLicensed = false
    expect(await failure(target("audit_destination").authorize(request(), ""))).toEqual({ status: 403, code: "license_required" })
  })

  it("restores a department through the department store and refuses invalid values", async () => {
    await target("departments").apply(input(DEPARTMENT, { name: "Ops", status: "active", parentDepartmentId: null }))
    expect(state.departmentUpdates).toEqual([{ name: "Ops", status: "active", parentDepartmentId: null }])
    expect(await failure(target("departments").apply(input(DEPARTMENT, { status: "gone" })))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
  })

  it("recreates a deleted IdP rule under its old id and updates a live one", async () => {
    await target("department-idp-rules").apply(
      input(RULE, { departmentId: DEPARTMENT, idpGroupId: "ops", priority: 3, enabled: true }, null),
    )
    expect(state.createdRules).toEqual([
      { input: { departmentId: DEPARTMENT, idpGroupId: "ops", priority: 3, enabled: true }, id: RULE },
    ])
    const updated = await target("department-idp-rules").apply(input(RULE, { priority: 5, enabled: false }))
    expect(updated.after).toEqual({ id: RULE, priority: 5, enabled: false })
  })

  it("turns a token limit the current rules reject into restore_invalid", async () => {
    state.rows = [
      {
        id: LIMIT,
        tenantId: TENANT,
        name: "Monthly",
        target: "global",
        roleId: null,
        departmentId: null,
        period: "monthly",
        limitType: "cost",
        maxTokens: null,
        maxCostMicroCents: 10,
        startsAt: new Date("2026-12-01T00:00:00.000Z"),
        endsAt: null,
        enabled: true,
      },
    ]
    const refused = await failure(
      target("token_limit").apply(input(LIMIT, { endsAt: "2026-11-01T00:00:00.000Z", startsAt: "2026-12-01T00:00:00.000Z" })),
    )
    expect(refused).toEqual({ status: 409, code: "restore_invalid" })
    const applied = await target("token_limit").apply(input(LIMIT, { enabled: false, maxCostMicroCents: 20 }))
    expect(applied.after).toMatchObject({ id: LIMIT, enabled: false, maxCostMicroCents: 20 })
  })

  it("refuses sandbox values the current sandbox schema rejects", async () => {
    state.rows = [{ id: LIMIT, tenantId: TENANT, scope: "user", scopeId: "alice" }]
    expect(await failure(target("sandbox-policies").apply(input(LIMIT, { allowHosts: ["Not A Host"] })))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
  })

  it("restores budget limits on the same budget and refuses when the upsert lands on another one", async () => {
    const applied = await target("gateway-budget-policies").apply(input(BUDGET, { requestLimit: 50, enabled: false }))
    expect(state.budgetUpserts[0]).toMatchObject({ scope: { scopeType: "tenant" }, periodType: "monthly", requestLimit: 50, enabled: false })
    expect(applied.after).toMatchObject({ id: BUDGET, requestLimit: 50 })
    expect(await failure(target("gateway-budget-policies").apply(input(BUDGET, { requestLimit: 0 })))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
    state.budgetId = "c1000000-0000-4000-8000-0000000000ff"
    expect(await failure(target("gateway-budget-policies").apply(input(BUDGET, { requestLimit: 60 })))).toEqual({
      status: 409,
      code: "changed_since",
    })
  })

  it("restores audit destinations through the Enterprise module and refuses an invalid policy", async () => {
    await target("audit_destination").apply(input("", { default: "os_log", overrides: [] }, { default: "both", overrides: [] }))
    expect(state.destinations).toEqual([{ default: "os_log", overrides: [] }])
    expect(await failure(target("audit_destination").apply(input("", { default: "nowhere" })))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
  })
})
