import { describe, it, expect, mock, beforeEach } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"

const access = createAccessSimulator()
const listCalls: Array<{ tenantId: string; integrationAccessKeyId?: string | null }> = []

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
}))

const auditDetails: Array<Record<string, unknown> | undefined> = []
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (
    _auth: unknown,
    _request: Request,
    _status: number,
    options?: { details?: Record<string, unknown> },
  ) => {
    auditDetails.push(options?.details)
  },
}))

let listedPolicies: Array<Record<string, unknown>> = []
let currentWarnings: Array<Record<string, unknown>> = []
const upserts: Array<Record<string, unknown>> = []
let upsertResult: Record<string, unknown> = { ok: true, policy: { id: "c0000000-0000-4000-8000-000000000001" } }

mock.module("#lib/server/gateway-budget-policy-store.ts", () => ({
  listGatewayBudgetPoliciesForAdmin: async (query: { tenantId: string; integrationAccessKeyId?: string | null }) => {
    listCalls.push(query)
    if (query.integrationAccessKeyId && !/^[0-9a-f-]{36}$/i.test(query.integrationAccessKeyId)) {
      return { ok: false, reasonCode: "invalid_integration_access_key" }
    }
    return { ok: true, policies: listedPolicies, policyVersion: "v1" }
  },
  deleteGatewayBudgetPolicyForAdmin: async () => ({ ok: true }),
}))

mock.module("#lib/server/gateway-budget-policy-admin.ts", () => ({
  upsertGatewayBudgetPolicy: async (input: Record<string, unknown>) => {
    upserts.push(input)
    return upsertResult
  },
}))

mock.module("#lib/server/gateway-budget-warning.ts", () => ({
  listCurrentBudgetWarnings: async () => currentWarnings,
}))

let periodUsage = new Map<string, Record<string, unknown>>()
const usageReads: Array<{ tenantId: string; policyIds: string[] }> = []
mock.module("#lib/server/gateway-budget-usage.ts", () => ({
  readGatewayBudgetUsage: async (tenantId: string, policies: Array<{ id: string }>) => {
    usageReads.push({ tenantId, policyIds: policies.map((policy) => policy.id) })
    return periodUsage
  },
}))

mock.module("#lib/server/created-once.ts", () => ({
  createdOnce: async (_name: string, _request: Request, _auth: unknown, _body: unknown, run: () => Promise<Response>) =>
    run(),
}))

const { GET, POST } = await import("./+server")

const listEvent = (query = "") => routeEvent(`http://localhost/api/v1/gateway-budget-policies${query}`)

describe("GET /api/v1/gateway-budget-policies", () => {
  beforeEach(() => {
    listCalls.length = 0
    access.signIn(adminPrincipal())
  })

  it("returns 401 when unauthenticated", async () => {
    access.signOut()
    expect((await GET(listEvent())).status).toBe(401)
  })

  it("returns 403 for a member without a usage view permission", async () => {
    access.signIn(principal())
    expect((await GET(listEvent())).status).toBe(403)
    expect(listCalls).toHaveLength(0)
  })

  it("allows a usage viewer and scopes to the caller's tenant", async () => {
    access.signIn(principal({ flags: { view_all_usage: true } }))
    expect((await GET(listEvent())).status).toBe(200)
    access.signIn(adminPrincipal({ tenantId: FOREIGN_TENANT_ID }))
    await GET(listEvent())
    expect(listCalls.map((call) => call.tenantId)).toEqual([HOME_TENANT_ID, FOREIGN_TENANT_ID])
  })

  it("lets a budget manager read the policies they are allowed to change", async () => {
    access.signIn(principal({ flags: { manage_usage: true } }))
    expect((await GET(listEvent())).status).toBe(200)
  })

  it("marks a policy whose soft limit was reached in the current period", async () => {
    const policyId = "c0000000-0000-4000-8000-000000000002"
    listedPolicies = [{ id: policyId, scopeType: "user", periodType: "daily", hardLimitEnabled: false }]
    const today = new Date()
    const periodStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()))
    currentWarnings = [
      { policyId, periodStart: periodStart.toISOString(), limitKind: "requests", reachedAt: today.toISOString() },
    ]
    const response = await GET(listEvent())
    const body = (await response.json()) as { data: Array<{ softLimitReachedAt: string | null }> }
    expect(body.data[0]!.softLimitReachedAt).toBe(today.toISOString())
    listedPolicies = []
    currentWarnings = []
  })

  it("adds this period's usage to each policy, read in the caller's tenant", async () => {
    const policyId = "c0000000-0000-4000-8000-000000000003"
    const otherId = "c0000000-0000-4000-8000-000000000004"
    listedPolicies = [
      { id: policyId, scopeType: "tenant", periodType: "monthly", requestLimit: 10 },
      { id: otherId, scopeType: "tenant", periodType: "daily", requestLimit: 10 },
    ]
    const used = { periodStart: "2026-12-01T00:00:00.000Z", requests: 4, tokens: 120, costMicroCents: 9 }
    periodUsage = new Map([[policyId, used]])
    usageReads.length = 0
    const response = await GET(listEvent())
    const body = (await response.json()) as { data: Array<{ id: string; usage: unknown }> }
    expect(body.data.map((policy) => [policy.id, policy.usage])).toEqual([
      [policyId, used],
      [otherId, null],
    ])
    expect(usageReads).toEqual([{ tenantId: HOME_TENANT_ID, policyIds: [policyId, otherId] }])
    listedPolicies = []
    periodUsage = new Map()
  })

  it("answers the policies as a data array with no sibling keys", async () => {
    const response = await GET(listEvent())
    expect(await response.json()).toEqual({ data: [] })
  })

  it("returns 400 for a malformed key filter", async () => {
    expect((await GET(listEvent("?integrationAccessKeyId=../../etc"))).status).toBe(400)
  })

  it("denies department-only viewers before reading deployment-wide key policies", async () => {
    access.signIn(principal({ flags: { view_department_usage: true }, departmentIds: ["dept-a"] }))
    expect((await GET(listEvent())).status).toBe(403)
    expect(listCalls).toHaveLength(0)
  })
})

const createEvent = (payload: unknown) =>
  routeEvent("http://localhost/api/v1/gateway-budget-policies", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  })

const USER_ID = "d0000000-0000-4000-8000-000000000001"
const ROLE_ID = "d0000000-0000-4000-8000-000000000002"
const DEPARTMENT_ID = "d0000000-0000-4000-8000-000000000003"
const KEY_ID = "d0000000-0000-4000-8000-000000000004"

describe("POST /api/v1/gateway-budget-policies for every caller", () => {
  beforeEach(() => {
    upserts.length = 0
    auditDetails.length = 0
    upsertResult = { ok: true, policy: { id: "c0000000-0000-4000-8000-000000000001" } }
    access.signIn(adminPrincipal())
  })

  it("returns 401 when unauthenticated", async () => {
    access.signOut()
    expect((await POST(createEvent({ scopeType: "tenant", periodType: "daily", requestLimit: 5 }))).status).toBe(401)
    expect(upserts).toHaveLength(0)
  })

  it("saves tenant, user, role and department budgets for the caller's tenant", async () => {
    const bodies = [
      { scopeType: "tenant", periodType: "daily", requestLimit: 5 },
      { scopeType: "user", userId: USER_ID, periodType: "monthly", tokenLimit: 1000, hardLimitEnabled: false },
      { scopeType: "role", roleId: ROLE_ID, periodType: "daily", requestLimit: 5 },
      { scopeType: "department", departmentId: DEPARTMENT_ID, periodType: "daily", estimatedCostLimitMicroCents: 9 },
    ]
    for (const body of bodies) expect((await POST(createEvent(body))).status).toBe(201)
    expect(upserts.map((call) => call.scope)).toEqual([
      { scopeType: "tenant" },
      { scopeType: "user", userId: USER_ID },
      { scopeType: "role", roleId: ROLE_ID },
      { scopeType: "department", departmentId: DEPARTMENT_ID },
    ])
    expect(upserts.every((call) => call.tenantId === HOME_TENANT_ID)).toBe(true)
    expect(upserts[1]).toMatchObject({ hardLimitEnabled: false, tokenLimit: 1000 })
  })

  it("keeps an integration key body without a scope working as a key budget", async () => {
    expect(
      (await POST(createEvent({ integrationAccessKeyId: KEY_ID, periodType: "daily", requestLimit: 1 }))).status,
    ).toBe(201)
    expect(upserts[0]!.scope).toEqual({ scopeType: "integration_key", integrationAccessKeyId: KEY_ID })
  })

  it("records the changed budget fields by name when an existing budget is updated", async () => {
    const policyId = "c0000000-0000-4000-8000-000000000001"
    listedPolicies = [{ id: policyId, scopeType: "tenant", periodType: "daily", requestLimit: 5, enabled: true }]
    upsertResult = {
      ok: true,
      policy: { id: policyId, scopeType: "tenant", periodType: "daily", requestLimit: 9, enabled: true },
    }
    expect((await POST(createEvent({ scopeType: "tenant", periodType: "daily", requestLimit: 9 }))).status).toBe(201)
    listedPolicies = []
    expect(auditDetails[0]).toEqual(
      expect.objectContaining({ change: expect.objectContaining({ v: 1, fields: ["requestLimit"], masked: [] }) }),
    )
  })

  it("refuses a scope without its subject, a subject for another scope and a missing scope", async () => {
    const invalid = [
      { scopeType: "user", periodType: "daily", requestLimit: 1 },
      { scopeType: "tenant", userId: USER_ID, periodType: "daily", requestLimit: 1 },
      { scopeType: "role", roleId: ROLE_ID, departmentId: DEPARTMENT_ID, periodType: "daily", requestLimit: 1 },
      { periodType: "daily", requestLimit: 1 },
      { scopeType: "user", userId: "not-a-uuid", periodType: "daily", requestLimit: 1 },
      { scopeType: "everyone", periodType: "daily", requestLimit: 1 },
      { scopeType: "tenant", periodType: "daily" },
      { scopeType: "tenant", periodType: "daily", requestLimit: 1, tenantId: FOREIGN_TENANT_ID },
    ]
    for (const body of invalid) expect((await POST(createEvent(body))).status).toBe(400)
    expect(upserts).toHaveLength(0)
  })

  it("answers 400 when the subject is not in this deployment", async () => {
    upsertResult = { ok: false, reasonCode: "invalid_budget_user" }
    const response = await POST(
      createEvent({ scopeType: "user", userId: USER_ID, periodType: "daily", requestLimit: 1 }),
    )
    expect(response.status).toBe(400)
    upsertResult = { ok: false, reasonCode: "invalid_budget_department" }
    expect(
      (
        await POST(
          createEvent({ scopeType: "department", departmentId: DEPARTMENT_ID, periodType: "daily", requestLimit: 1 }),
        )
      ).status,
    ).toBe(400)
  })
})

describe("POST /api/v1/gateway-budget-policies", () => {
  it("rejects a usage viewer with 403", async () => {
    access.signIn(principal({ flags: { view_all_usage: true } }))
    const res = await POST(
      routeEvent("http://localhost/api/v1/gateway-budget-policies", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    )
    expect(res.status).toBe(403)
  })
})
