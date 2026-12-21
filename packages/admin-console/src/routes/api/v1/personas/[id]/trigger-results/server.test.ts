import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  createFakeDb,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"
import * as actualDepartmentAuth from "#lib/server/department-auth.ts"
import * as actualTriggerResults from "#lib/server/persona-trigger-results.ts"

const HOME_PERSONA = "e1000000-0000-4000-8000-000000000031"
const FOREIGN_PERSONA = "e9000000-0000-4000-8000-000000000039"
const HARNESS = { version: 1, triggers: [{ event: "before_finish", action: { kind: "run_script", script: "lint" } }] }

const tables: Record<string, Record<string, unknown>[]> = {}
const fake = createFakeDb(tables)
const access = createAccessSimulator()
const calls: Array<{ tenantId: string; harness: unknown }> = []
const reads: Array<Record<string, unknown> | undefined> = []

mock.module("#db", () => ({ db: fake.db, withTenantDbTransaction: fake.withTenantDbTransaction }))
mock.module("#lib/server/department-auth.ts", () => ({
  ...actualDepartmentAuth,
  requireAnyPermission: access.requireAnyPermission,
}))
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, _status: number, options?: Record<string, unknown>) => {
    reads.push(options)
  },
}))
mock.module("#lib/server/persona-trigger-results.ts", () => ({
  PersonaTriggerResults: {
    ...actualTriggerResults.PersonaTriggerResults,
    forHarness: async (tenantId: string, harness: unknown) => {
      calls.push({ tenantId, harness })
      return [
        {
          id: "f1000000-0000-4000-8000-000000000001",
          at: "2026-12-18T10:00:00.000Z",
          outcome: "refused",
          subject: { event: "before_finish", action: "run_script", name: "lint" },
          code: "digest_mismatch",
          actor: "dev@example.test",
        },
      ]
    },
  },
}))

const { GET } = await import("./+server")

const read = (id: string) =>
  GET(routeEvent(`http://localhost/api/v1/personas/${id}/trigger-results`, {}, { id }))

beforeEach(() => {
  tables.agent_persona = [
    { id: HOME_PERSONA, tenantId: HOME_TENANT_ID, name: "reviewer", harness: HARNESS },
    { id: FOREIGN_PERSONA, tenantId: FOREIGN_TENANT_ID, name: "reviewer", harness: HARNESS },
  ]
  calls.length = 0
  reads.length = 0
  access.signIn(adminPrincipal())
})

describe("GET /api/v1/personas/{id}/trigger-results", () => {
  it("answers 401 without a session and 403 without the audit trail permission, before any read", async () => {
    access.signOut()
    expect((await read(HOME_PERSONA)).status).toBe(401)
    access.signIn(principal({ flags: { manage_ai: true } }))
    expect((await read(HOME_PERSONA)).status).toBe(403)
    expect(calls).toEqual([])
    expect(reads).toEqual([])
  })

  it("answers 400 to an id that is not a persona id", async () => {
    expect((await read("not-an-id")).status).toBe(400)
    expect(calls).toEqual([])
  })

  it("answers 404 for a persona of another tenant (IDOR, foreign-tenant negative control)", async () => {
    expect((await read(FOREIGN_PERSONA)).status).toBe(404)
    expect(calls).toEqual([])
  })

  it("lists the trigger results of the caller's own persona", async () => {
    access.signIn(principal({ flags: { view_audit_trail: true } }))
    const response = await read(HOME_PERSONA)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(calls).toEqual([{ tenantId: HOME_TENANT_ID, harness: HARNESS }])
    const body = (await response.json()) as { data: { results: unknown[]; personaName: string } }
    expect(body.data.personaName).toBe("reviewer")
    expect(body.data.results).toHaveLength(1)
    expect(reads).toEqual([
      { forceLog: true, resource: "audit_trail", action: "read", details: { filters: ["persona_triggers"], personaId: HOME_PERSONA } },
    ])
  })
})
