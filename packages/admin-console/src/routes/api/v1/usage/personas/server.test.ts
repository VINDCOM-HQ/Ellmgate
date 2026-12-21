import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"
import * as actualDepartmentAuth from "#lib/server/department-auth.ts"
import * as actualPersonaUsage from "#lib/server/persona-usage.ts"

const access = createAccessSimulator()
const ENGINEERING = "d1000000-0000-4000-8000-000000000001"

const calls: Array<{ scope: unknown; query: unknown }> = []
const ZERO = {
  inputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costMicroCents: 0,
  requestCount: 0,
}

mock.module("#lib/server/department-auth.ts", () => ({
  ...actualDepartmentAuth,
  requireAnyPermission: access.requireAnyPermission,
  resolveAllowedDepartmentIds: access.resolveAllowedDepartmentIds,
}))
mock.module("#lib/server/persona-usage.ts", () => ({
  PersonaUsage: {
    ...actualPersonaUsage.PersonaUsage,
    report: async (scope: unknown, query: unknown) => {
      calls.push({ scope, query })
      return {
        rows: [{ personaName: "reviewer", ...ZERO, costMicroCents: 170, requestCount: 3 }],
        total: { ...ZERO, costMicroCents: 170, requestCount: 3 },
        unattributed: { ...ZERO, costMicroCents: 1027, requestCount: 4 },
        attributedSources: ["console_assistant", "admin_chat"],
      }
    },
  },
}))

const { GET } = await import("./+server")

const read = (query: string) => GET(routeEvent(`http://localhost/api/v1/usage/personas?${query}`))

beforeEach(() => {
  access.signIn(adminPrincipal())
  calls.length = 0
})

describe("GET /api/v1/usage/personas", () => {
  it("answers 401 without a session and 403 without a usage permission, before any read", async () => {
    access.signOut()
    expect((await read("from=2026-12-01&to=2026-12-18")).status).toBe(401)
    access.signIn(principal())
    expect((await read("from=2026-12-01&to=2026-12-18")).status).toBe(403)
    access.signIn(principal({ flags: { manage_ai: true, view_configuration: true } }))
    expect((await read("from=2026-12-01&to=2026-12-18")).status).toBe(403)
    expect(calls).toEqual([])
  })

  it.each([
    ["a malformed date", "from=yesterday&to=2026-12-18"],
    ["a range over a year", "from=2025-01-01&to=2026-12-18"],
    ["an end before the start", "from=2026-12-18&to=2026-12-01"],
    ["an unknown grouping", "from=2026-12-01&to=2026-12-18&groupBy=model"],
    ["a persona name that is not a name", "from=2026-12-01&to=2026-12-18&persona=Not%20Valid!"],
    ["an unknown parameter", "from=2026-12-01&to=2026-12-18&tenantId=" + FOREIGN_TENANT_ID],
  ])("answers 400 to %s and reads nothing", async (_label, query) => {
    expect((await read(query)).status).toBe(400)
    expect(calls).toEqual([])
  })

  it("reads only the caller's tenant, whatever the query says (foreign-tenant negative control)", async () => {
    const response = await read("from=2026-12-01&to=2026-12-18&groupBy=day&persona=reviewer")
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(calls).toEqual([
      {
        scope: { tenantId: HOME_TENANT_ID, departmentIds: null },
        query: { from: "2026-12-01", to: "2026-12-18", groupBy: "day", persona: "reviewer" },
      },
    ])
    const body = (await response.json()) as { data: Record<string, unknown> }
    expect(Object.keys(body)).toEqual(["data"])
    expect(body.data).toMatchObject({
      rows: [{ personaName: "reviewer", costMicroCents: 170 }],
      total: { costMicroCents: 170 },
      unattributed: { costMicroCents: 1027, requestCount: 4 },
      attributedSources: ["console_assistant", "admin_chat"],
      currency: "USD",
    })
  })

  it("limits a department-scoped reader to their departments", async () => {
    access.signIn(principal({ flags: { view_department_usage: true }, departmentIds: [ENGINEERING] }))
    expect((await read("from=2026-12-01&to=2026-12-18")).status).toBe(200)
    expect(calls[0]?.scope).toEqual({ tenantId: HOME_TENANT_ID, departmentIds: [ENGINEERING] })
    expect(calls[0]?.query).toMatchObject({ groupBy: "persona" })
  })
})
