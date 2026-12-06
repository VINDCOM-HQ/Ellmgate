import { beforeEach, describe, expect, it, mock } from "bun:test"
import { PgDialect } from "drizzle-orm/pg-core"
import type { SQL } from "drizzle-orm"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "a0000000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "a0000000-0000-4000-8000-0000000000ff"
const USER = "b0000000-0000-4000-8000-000000000002"
const DEPT_A = "d0000000-0000-4000-8000-00000000000a"
const DEPT_B = "d0000000-0000-4000-8000-00000000000b"

let authResult: { tenantId: string; userId: string } | Error = { tenantId: TENANT, userId: USER }
let allowedDepartments: string[] | null = null
let limitRows: Array<Record<string, unknown>> = []
const whereClauses: SQL[] = []
const evaluated: Array<{ limitId: unknown; departmentId: string }> = []

function chain(result: unknown[]) {
  const node: Record<string, unknown> = {}
  for (const method of ["from", "leftJoin", "groupBy", "orderBy"]) node[method] = () => node
  node.where = (clause: SQL) => {
    whereClauses.push(clause)
    return node
  }
  node.limit = async () => result
  node.then = (resolve: (value: unknown[]) => unknown) => resolve(result)
  return node
}

mock.module("#db", () => ({
  db: () => ({ select: () => chain([]) }),
}))

mock.module("#lib/server/department-auth.ts", () => ({
  requireAnyPermission: async () => {
    if (authResult instanceof Error) throw authResult
    return authResult
  },
  resolveAllowedDepartmentIds: async () => allowedDepartments,
}))

mock.module("#lib/server/token-limit-evaluator.ts", () => ({
  loadEnabledTokenLimits: async (tenantId: string) => limitRows.filter((row) => row.tenantId === tenantId),
  evaluateLimitRow: async (limit: Record<string, unknown>, subject: { departmentId: string }) => {
    evaluated.push({ limitId: limit.id, departmentId: subject.departmentId })
    return {
      managed: {
        limitType: "tokens",
        maxTokens: 100,
        currentTokens: 95,
        currentCostMicroCents: 0,
        maxCostMicroCents: undefined,
      },
    }
  },
}))

mock.module("@vindcom/platform-core/schemas/token-limit", () => ({
  TokenLimit: {
    isActiveAt: (limit: { enabled: boolean; endsAt: Date | null }) => limit.enabled && limit.endsAt === null,
    isExceeded: (managed: { currentTokens: number; maxTokens: number }) => managed.currentTokens >= managed.maxTokens,
  },
}))

const { GET } = await import("./+server")

function limit(id: string, departmentId: string, tenantId = TENANT) {
  return { id, tenantId, target: "department", departmentId, enabled: true, endsAt: null, name: id }
}

async function get() {
  return GET({
    request: new Request("http://localhost/api/v1/usage/governance"),
    url: new URL("http://localhost/api/v1/usage/governance?from=2026-10-01&to=2026-10-31"),
  } as never)
}

describe("GET /api/v1/usage/governance", () => {
  beforeEach(() => {
    authResult = { tenantId: TENANT, userId: USER }
    allowedDepartments = null
    limitRows = [limit("limit-a", DEPT_A), limit("limit-b", DEPT_B), limit("foreign", DEPT_A, FOREIGN_TENANT)]
    whereClauses.length = 0
    evaluated.length = 0
  })

  it("returns 401 when unauthenticated", async () => {
    authResult = new ApiError(401, "Unauthorized")
    expect((await get()).status).toBe(401)
  })

  it("returns 403 without a usage permission", async () => {
    authResult = new ApiError(403, "Insufficient permissions")
    expect((await get()).status).toBe(403)
  })

  it("evaluates department limits through the shared evaluator and ignores foreign-tenant rows", async () => {
    const response = await get()
    expect(response.status).toBe(200)
    expect(evaluated).toEqual([
      { limitId: "limit-a", departmentId: DEPT_A },
      { limitId: "limit-b", departmentId: DEPT_B },
    ])
    const body = (await response.json()) as { data: { departmentsNearLimit: Array<{ percentUsed: number }> } }
    expect(body.data.departmentsNearLimit.map((row) => row.percentUsed)).toEqual([95, 95])
  })

  it("limits a department-scoped caller to their allowed departments", async () => {
    allowedDepartments = [DEPT_A]
    await get()
    expect(evaluated.map((row) => row.limitId)).toEqual(["limit-a"])
  })

  it("scopes the spend totals to the caller's tenant", async () => {
    await get()
    const rendered = whereClauses.map((clause) => new PgDialect().sqlToQuery(clause).params)
    expect(rendered.length).toBeGreaterThan(0)
    expect(rendered.every((params) => params.includes(TENANT))).toBe(true)
  })
})

describe("GET /api/v1/usage/governance validation", () => {
  beforeEach(() => {
    authResult = { tenantId: TENANT, userId: USER }
    allowedDepartments = null
    limitRows = []
    evaluated.length = 0
  })

  it("answers 400 to a missing or malformed date range", async () => {
    for (const search of ["", "?from=2026-10-01", "?from=last-week&to=2026-10-31", "?from=2026-10-01&to=31/10/2026"]) {
      const target = `http://localhost/api/v1/usage/governance${search}`
      const response = await GET({ request: new Request(target), url: new URL(target) } as never)
      expect(response.status).toBe(400)
    }
    expect(evaluated).toEqual([])
  })

  it("answers 400 to a reversed range or one longer than 366 days, with issues on to", async () => {
    for (const search of ["from=2026-10-31&to=2026-10-01", "from=2025-01-01&to=2026-01-02"]) {
      const target = `http://localhost/api/v1/usage/governance?${search}`
      const response = await GET({ request: new Request(target), url: new URL(target) } as never)
      expect(response.status).toBe(400)
      const body = await response.json()
      expect(body.error.code).toBe("invalid_request")
      expect(body.error.details.issues.map((issue: { path: string }) => issue.path)).toContain("to")
    }
    expect(evaluated).toEqual([])
  })
})
