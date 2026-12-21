import { beforeEach, describe, expect, it, mock } from "bun:test"
import { adminPrincipal, createAccessSimulator, principal, routeEvent } from "#lib/server/route-access.test-fixture.ts"
import * as actualDepartmentAuth from "#lib/server/department-auth.ts"

const access = createAccessSimulator()
const ENGINEERING = "d1000000-0000-4000-8000-000000000001"
const FINANCE = "d2000000-0000-4000-8000-000000000002"

const results: unknown[][] = []

function chain(rows: () => unknown[]): Record<string, unknown> {
  const node: Record<string, unknown> = {
    then: (resolve: (value: unknown[]) => unknown, reject?: (reason: unknown) => unknown) =>
      Promise.resolve(rows()).then(resolve, reject),
  }
  for (const method of ["from", "where", "groupBy", "leftJoin", "orderBy", "limit"]) node[method] = () => node
  return node
}

mock.module("#lib/server/department-auth.ts", () => ({
  ...actualDepartmentAuth,
  requireAnyPermission: access.requireAnyPermission,
  resolveAllowedDepartmentIds: access.resolveAllowedDepartmentIds,
}))
mock.module("#db", () => ({ db: () => ({ select: () => chain(() => results.shift() ?? []) }) }))

const personaCalls: unknown[] = []
const PERSONA_ZERO = {
  inputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costMicroCents: 0,
  requestCount: 0,
}
mock.module("#lib/server/persona-usage.ts", () => ({
  PersonaUsage: {
    report: async (scope: unknown) => {
      personaCalls.push(scope)
      return {
        rows: [{ personaName: "reviewer", ...PERSONA_ZERO, costMicroCents: 170, requestCount: 3 }],
        total: { ...PERSONA_ZERO, costMicroCents: 170, requestCount: 3 },
        unattributed: { ...PERSONA_ZERO, costMicroCents: 1027, requestCount: 4 },
        period: { ...PERSONA_ZERO, costMicroCents: 1197, requestCount: 7 },
        attributedSources: ["console_assistant", "admin_chat"],
      }
    },
  },
}))

const { GET } = await import("./+server")

const read = (query: string) => GET(routeEvent(`http://localhost/api/v1/usage?${query}`))

beforeEach(() => {
  access.signIn(adminPrincipal())
  results.length = 0
  personaCalls.length = 0
})

describe("GET /api/v1/usage", () => {
  it("answers 401 without a session and 403 without a usage permission", async () => {
    access.signOut()
    expect((await read("from=2026-11-01&to=2026-11-16")).status).toBe(401)
    access.signIn(principal())
    expect((await read("from=2026-11-01&to=2026-11-16")).status).toBe(403)
  })

  it("answers 400 to a malformed date range", async () => {
    expect((await read("from=yesterday&to=2026-11-16")).status).toBe(400)
  })

  it("answers 404 for a department outside the caller's scope", async () => {
    access.signIn(principal({ flags: { view_department_usage: true }, departmentIds: [ENGINEERING] }))
    expect((await read(`from=2026-11-01&to=2026-11-16&departmentId=${FINANCE}`)).status).toBe(404)
  })

  it("answers the report as a single data object", async () => {
    results.push(
      [{ activeModelCount: 2, inputTokens: "10", outputTokens: 5, requestCount: 1 }],
      [{ date: "2026-11-01", inputTokens: 10, outputTokens: 5, requestCount: 1 }],
    )
    const response = await read("from=2026-11-01&to=2026-11-16&groupBy=day")
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = (await response.json()) as Record<string, unknown> & {
      data: {
        rows: unknown[]
        truncated: boolean
        total: { inputTokens: number }
        currency: string
        activeModelCount: number
      }
    }
    expect(Object.keys(body)).toEqual(["data"])
    expect(body.data.rows).toHaveLength(1)
    expect(body.data.truncated).toBe(false)
    expect(body.data.total.inputTokens).toBe(10)
    expect(body.data.currency).toBe("USD")
    expect(body.data.activeModelCount).toBe(2)
  })

  it("caps the rows at 5000 and marks the report truncated while the totals cover the whole range", async () => {
    const rows = Array.from({ length: 5001 }, (_, index) => ({ userId: `u${index}`, inputTokens: 1 }))
    results.push([{ activeModelCount: 1, inputTokens: 5001 }], rows)
    const response = await read("from=2026-11-01&to=2026-11-16&groupBy=user")
    const body = (await response.json()) as {
      data: { rows: unknown[]; truncated: boolean; total: { inputTokens: number } }
    }
    expect(body.data.rows).toHaveLength(5000)
    expect(body.data.truncated).toBe(true)
    expect(body.data.total.inputTokens).toBe(5001)
  })

  it("answers 400 to a date range longer than 366 days or running backwards", async () => {
    expect((await read("from=2025-01-01&to=2026-01-02")).status).toBe(400)
    expect((await read("from=2026-11-16&to=2026-11-01")).status).toBe(400)
    expect((await read("from=2025-01-01&to=2026-01-01")).status).toBe(200)
  })

  it("accepts the day_model grouping and refuses the kebab-case spelling", async () => {
    expect((await read("from=2026-11-01&to=2026-11-16&groupBy=day_model")).status).toBe(200)
    expect((await read("from=2026-11-01&to=2026-11-16&groupBy=day-model")).status).toBe(400)
  })

  it("groups by persona with the unattributed usage as its own row and totals from the same events", async () => {
    access.signIn(principal({ flags: { view_department_usage: true }, departmentIds: [ENGINEERING] }))
    results.push([{ activeModelCount: 1, costMicroCents: 5, requestCount: 1 }])
    const response = await read("from=2026-12-01&to=2026-12-18&groupBy=persona")
    expect(response.status).toBe(200)
    expect(personaCalls).toEqual([{ tenantId: "a1000000-0000-4000-8000-000000000001", departmentIds: [ENGINEERING] }])
    const body = (await response.json()) as { data: { rows: Record<string, unknown>[]; total: { costMicroCents: number } } }
    expect(body.data.rows.map((row) => [row.personaName, row.costMicroCents])).toEqual([
      ["reviewer", 170],
      [null, 1027],
    ])
    expect(body.data.total.costMicroCents).toBe(1197)
  })
})
