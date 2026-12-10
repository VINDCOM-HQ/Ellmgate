import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import {
  CSRF_TOKEN,
  TENANT,
  buildRequest,
  harness,
  installRouteMocks,
  resetHarness,
} from "../../../../../test/helpers/agents-md-route-harness"

installRouteMocks()

const imports: Array<{ tenantId: string; rows: unknown[] }> = []

mock.module("#lib/server/department-auth.ts", () => ({
  requireAnyPermission: async (request: Request) => {
    if (harness.authMode === "unauthenticated") throw new ApiError(401, "Unauthorized")
    if (request.headers.get("x-csrf-token") !== CSRF_TOKEN) throw new ApiError(403, "CSRF validation failed")
    if (harness.authMode === "member") throw new ApiError(403, "Insufficient permissions")
    return { tenantId: TENANT, userId: "admin-subject", email: "admin@example.test", roles: [], session: null }
  },
}))

mock.module("#lib/server/department-utils.ts", () => ({
  importDepartmentAssignments: async (tenantId: string, rows: unknown[]) => {
    imports.push({ tenantId, rows })
    return { assigned: rows.length, skipped: 0 }
  },
}))

const { POST } = await import("./+server")

const PATH = "/api/v1/department-imports"
const CSV = "email,department\nada@example.com,ENG"

function post(body: unknown, options: { csrf?: boolean } = {}) {
  return POST({ request: buildRequest(PATH, "POST", body, options) } as never)
}

beforeEach(() => {
  resetHarness()
  imports.length = 0
})

describe("POST /api/v1/department-imports", () => {
  it("refuses unauthenticated, unprivileged and CSRF-less requests", async () => {
    harness.authMode = "unauthenticated"
    expect((await post({ csv: CSV })).status).toBe(401)
    harness.authMode = "member"
    expect((await post({ csv: CSV })).status).toBe(403)
    harness.authMode = "admin"
    expect((await post({ csv: CSV }, { csrf: false })).status).toBe(403)
    expect(imports).toEqual([])
  })

  it.each([
    ["an empty file", { csv: "" }],
    ["a missing file", {}],
    ["an unknown field", { csv: CSV, tenantId: "99990000-0000-4000-8000-000000000009" }],
  ])("rejects %s with 400", async (_label, body) => {
    expect((await post(body)).status).toBe(400)
    expect(imports).toEqual([])
  })

  it("imports only into the caller's tenant and audits the result", async () => {
    const response = await post({ csv: CSV })
    expect(response.status).toBe(200)
    expect((await response.json()).data).toEqual({ assigned: 1, skipped: 0 })
    expect(imports).toEqual([{ tenantId: TENANT, rows: [{ email: "ada@example.com", departmentCode: "ENG" }] }])
    expect(harness.audits).toHaveLength(1)
    expect(harness.audits[0]?.details).toEqual({
      resource: "department",
      action: "import",
      assigned: 1,
      skipped: 0,
      change: { v: 1, fields: ["departmentAssignments"], masked: [] },
    })
    expect(JSON.stringify(harness.audits[0]?.details)).not.toContain("ada@example.com")
  })
})
