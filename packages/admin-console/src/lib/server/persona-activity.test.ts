import { beforeEach, describe, expect, it, mock } from "bun:test"
import { HOME_TENANT_ID, createFakeDb } from "#lib/server/route-access.test-fixture.ts"
import * as actualPersonaUsage from "#lib/server/persona-usage.ts"
import * as actualTriggerResults from "#lib/server/persona-trigger-results.ts"
import { ApiError } from "@vindcom/platform-core/http/api-error"

const ENGINEERING = "d1000000-0000-4000-8000-000000000001"
const ADA = "b1000000-0000-4000-8000-000000000011"
const ZERO = {
  inputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costMicroCents: 0,
  requestCount: 0,
}

const tables: Record<string, Record<string, unknown>[]> = {}
const fake = createFakeDb(tables)
const usageCalls: Array<{ scope: unknown; query: Record<string, unknown> }> = []
const triggerCalls: unknown[] = []
let departments: readonly string[] | null | Error = null
const reads: Array<Record<string, unknown> | undefined> = []
let licensed = false

mock.module("#db", () => ({ db: fake.db, withTenantDbTransaction: fake.withTenantDbTransaction }))
mock.module("#lib/server/department-auth.ts", () => ({
  resolveAllowedDepartmentIds: async () => {
    if (departments instanceof Error) throw departments
    return departments
  },
}))
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, _status: number, options?: Record<string, unknown>) => {
    reads.push(options)
  },
}))
mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => ({}),
  hasLicenseFeature: () => licensed,
}))
mock.module("#lib/server/persona-usage.ts", () => ({
  PersonaUsage: {
    ...actualPersonaUsage.PersonaUsage,
    report: async (scope: unknown, query: Record<string, unknown>) => {
      usageCalls.push({ scope, query })
      const rows =
        query.groupBy === "day"
          ? [{ date: "2026-12-17", ...ZERO, costMicroCents: 40, requestCount: 2 }]
          : [{ userId: ADA, ...ZERO, costMicroCents: 40, requestCount: 2 }]
      return {
        rows,
        total: { ...ZERO, costMicroCents: 40, requestCount: 2 },
        unattributed: { ...ZERO, costMicroCents: 60, requestCount: 3 },
        period: { ...ZERO, costMicroCents: 140, requestCount: 7 },
        attributedSources: [],
      }
    },
    rows: async (scope: unknown, query: Record<string, unknown>) => {
      usageCalls.push({ scope, query })
      return { rows: [{ userId: ADA, ...ZERO, costMicroCents: 40, requestCount: 2 }], truncated: false }
    },
    summaryByPersona: async (scope: unknown) => {
      usageCalls.push({ scope, query: { summary: true } })
      return { reviewer: { ...ZERO, costMicroCents: 40, requestCount: 2 } }
    },
  },
}))
mock.module("#lib/server/persona-trigger-results.ts", () => ({
  PersonaTriggerResults: {
    ...actualTriggerResults.PersonaTriggerResults,
    forHarness: async (tenantId: string) => {
      triggerCalls.push(tenantId)
      return []
    },
  },
}))

const { PersonaActivity } = await import("./persona-activity")

const AUTH = { tenantId: HOME_TENANT_ID, userId: ADA, email: "ada@example.test", roles: [], session: null } as never
const NOW = new Date("2026-12-18T12:00:00Z")
const REQUEST = new Request("http://localhost/personas/x")
const HARNESS = { version: 1, triggers: [{ event: "before_finish" as const, action: { kind: "run_script" as const, script: "lint" } }] }

beforeEach(() => {
  tables.user = [{ id: ADA, tenantId: HOME_TENANT_ID, email: "ada@example.test", displayName: "Ada" }]
  usageCalls.length = 0
  triggerCalls.length = 0
  departments = null
  licensed = false
  reads.length = 0
})

describe("PersonaActivity", () => {
  it("shows no usage without a usage permission and reads nothing", async () => {
    expect(await PersonaActivity.usage(AUTH, { manage_ai: true }, "reviewer", NOW)).toBeNull()
    expect(await PersonaActivity.spendByPersona(AUTH, { view_configuration: true }, NOW)).toBeNull()
    expect(usageCalls).toEqual([])
  })

  it("reads the last 30 days of one persona per day and per person, in the caller's departments", async () => {
    departments = [ENGINEERING]
    const usage = await PersonaActivity.usage(AUTH, { view_department_usage: true }, "reviewer", NOW)
    expect(usageCalls.map((call) => call.scope)).toEqual([
      { tenantId: HOME_TENANT_ID, departmentIds: [ENGINEERING] },
      { tenantId: HOME_TENANT_ID, departmentIds: [ENGINEERING] },
    ])
    expect(usageCalls.map((call) => call.query)).toEqual([
      { from: "2026-11-19", to: "2026-12-18", groupBy: "day", persona: "reviewer" },
      { from: "2026-11-19", to: "2026-12-18", groupBy: "user", persona: "reviewer" },
    ])
    expect(usage?.people).toEqual([{ label: "Ada", costMicroCents: 40, requestCount: 2 }])
    expect(usage?.daily.map((row) => row.date)).toEqual(["2026-12-17"])
    expect(usage?.unattributed.costMicroCents).toBe(60)
    expect(usage?.period.costMicroCents).toBe(140)
  })

  it("shows no usage when the caller's department scope is refused, and lets other failures through", async () => {
    departments = new ApiError(403, "No department scope is configured for this account")
    expect(await PersonaActivity.usage(AUTH, { view_department_usage: true }, "reviewer", NOW)).toBeNull()
    expect(usageCalls).toEqual([])
    departments = new Error("database unavailable")
    await expect(PersonaActivity.usage(AUTH, { view_department_usage: true }, "reviewer", NOW)).rejects.toThrow("database unavailable")
  })

  it("summarises spend per persona for the list", async () => {
    expect(await PersonaActivity.spendByPersona(AUTH, { view_all_usage: true }, NOW)).toEqual({
      reviewer: expect.objectContaining({ costMicroCents: 40 }),
    })
  })

  it("shows trigger results only to audit trail readers, with the edition's detail level", async () => {
    expect(await PersonaActivity.triggers(AUTH, REQUEST, { manage_ai: true }, HARNESS)).toBeNull()
    expect(triggerCalls).toEqual([])
    expect(await PersonaActivity.triggers(AUTH, REQUEST, { view_audit_trail: true }, HARNESS)).toEqual({
      configured: 1,
      results: [],
      fullDetail: false,
    })
    licensed = true
    expect((await PersonaActivity.triggers(AUTH, REQUEST, { view_audit_trail: true }, HARNESS))?.fullDetail).toBe(true)
    expect(triggerCalls).toEqual([HOME_TENANT_ID, HOME_TENANT_ID])
    expect(reads).toHaveLength(2)
    expect(reads[0]).toMatchObject({ forceLog: true, resource: "audit_trail", action: "read", details: { filters: ["persona_triggers"] } })
  })
})
