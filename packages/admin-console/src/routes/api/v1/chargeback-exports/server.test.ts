import { beforeEach, describe, expect, it, mock } from "bun:test"
import { PgDialect } from "drizzle-orm/pg-core"
import type { SQL } from "drizzle-orm"
import { ApiError } from "#lib/server/api-utils.ts"

let permitted = true
let anonymous = false
const whereClauses: SQL[] = []
let scope: string[] | null = null

mock.module("#lib/server/department-auth.ts", () => ({
  requireAnyPermission: async (_request: Request, permissions: readonly string[]) => {
    if (anonymous) throw new ApiError(401, "Unauthorized")
    if (!permitted || !permissions.includes("export_chargeback")) throw new ApiError(403, "Insufficient permissions")
    return { tenantId: "a0000000-0000-4000-8000-000000000001", userId: "u", roles: [] }
  },
  resolveChargebackDepartmentIds: async () => scope,
}))
mock.module("#lib/server/audit.ts", () => ({ auditLog: async () => undefined }))

const rows = [
  {
    departmentId: "d1",
    costCentre: "+CC1",
    departmentName: '=HYPERLINK("http://evil","x")',
    departmentCode: "@ENG",
    glAccount: "-400",
    inputTokens: 10,
    outputTokens: 5,
    costMicroCents: 150_000_000,
    requestCount: 2,
    cacheWriteTokens: 7,
    unpricedRequestCount: 1,
    estimatedRequestCount: 1,
  },
]

mock.module("#db", () => ({
  db: () => {
    const builder: Record<string, unknown> = {
      select: () => builder,
      from: () => builder,
      leftJoin: () => builder,
      where: (clause: SQL) => {
        whereClauses.push(clause)
        return builder
      },
      groupBy: () => Promise.resolve(rows),
    }
    return builder
  },
}))

const { GET } = await import("./+server")

function call(query = "from=2026-10-01&to=2026-10-31") {
  const url = `http://localhost/api/v1/chargeback-exports?${query}`
  return GET({ request: new Request(url), url: new URL(url) } as never)
}

describe("GET /api/v1/chargeback-exports", () => {
  beforeEach(() => {
    permitted = true
    scope = null
  })

  it("returns 403 without export_chargeback or a department admin permission", async () => {
    permitted = false
    expect((await call()).status).toBe(403)
  })

  it("lets an export_chargeback holder export on that permission alone", async () => {
    const res = await call()
    expect(res.status).toBe(200)
    expect(res.headers.get("cache-control")).toBe("no-store")
  })

  it("neutralises spreadsheet formulas in every text cell", async () => {
    const csv = await (await call()).text()
    const dataLine = csv.split("\n")[1] ?? ""
    expect(dataLine).toContain(`"'=HYPERLINK(""http://evil"",""x"")"`)
    expect(dataLine).toContain("'@ENG")
    expect(dataLine).toContain("'+CC1")
    expect(dataLine).toContain("'-400")
    expect(dataLine).toContain("1.500000")
  })

  it("returns 400 for a reversed range or one longer than 366 days", async () => {
    for (const query of ["from=2026-10-31&to=2026-10-01", "from=2025-01-01&to=2026-01-02"]) {
      const response = await call(query)
      expect(response.status).toBe(400)
      expect((await response.json()).error.details.issues.map((issue: { path: string }) => issue.path)).toContain("to")
    }
  })

  it("returns 400 for malformed dates", async () => {
    expect((await call("from=bad&to=2026-10-31")).status).toBe(400)
  })

  it("identifies unknown pricing alongside the known USD subtotal", async () => {
    const csv = await (await call()).text()
    expect(csv.split("\n")[0]).toContain("cache_write_tokens,unpriced_request_count,estimated_request_count,cost_basis")
    expect(csv.split("\n")[1]).toEndWith("7,1,1,known_priced_subtotal_usd")
  })
})

describe("GET /api/v1/chargeback-exports access", () => {
  beforeEach(() => {
    permitted = true
    anonymous = false
    scope = null
    whereClauses.length = 0
  })

  it("answers 401 without a session and runs no query", async () => {
    anonymous = true
    expect((await call()).status).toBe(401)
    expect(whereClauses).toEqual([])
  })

  it("filters by the caller's tenant and department scope, ignoring a foreign tenant id", async () => {
    scope = ["d1000000-0000-4000-8000-000000000001"]
    const response = await call("from=2026-10-01&to=2026-10-31&tenantId=f9000000-0000-4000-8000-000000000009")
    expect(response.status).toBe(200)
    const params = whereClauses.flatMap((clause) => new PgDialect().sqlToQuery(clause).params)
    expect(params).toContain("a0000000-0000-4000-8000-000000000001")
    expect(params).toContain("d1000000-0000-4000-8000-000000000001")
    expect(params).not.toContain("f9000000-0000-4000-8000-000000000009")
  })
})
