import { beforeEach, describe, expect, mock, test } from "bun:test"
import { getTableName } from "drizzle-orm"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "11110000-0000-4000-8000-000000000001"
const SERVER_GRANT_ID = "11110000-0000-4000-8000-0000000000a1"
const TOOL_GRANT_ID = "11110000-0000-4000-8000-0000000000a2"
const FOREIGN_GRANT_ID = "22220000-0000-4000-8000-0000000000a3"
const CSRF_TOKEN = "csrf-token-abc"

type Row = Record<string, unknown>

const fixtures = new Map<string, Row[]>()
const auditCalls: Array<{ status: number; details?: Record<string, unknown> }> = []
const deletes: string[] = []
let published = 0

function setRows(table: string, rows: Row[]): void {
  fixtures.set(table, rows)
}

function makeDb() {
  return {
    delete(table: unknown) {
      const tableName = getTableName(table as never)
      deletes.push(tableName)
      return {
        where: () => ({
          returning: async () => fixtures.get(tableName) ?? [],
        }),
      }
    },
  }
}

interface AuthDouble {
  tenantId: string
  userId: string
  email: string
  roles: string[]
  session: { csrfToken: string } | null
}

let authResult: AuthDouble | Error
let csrfFailure: Error | null

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => {
    if (authResult instanceof Error) throw authResult
    return authResult
  },
  validateCsrf: () => {
    if (csrfFailure) throw csrfFailure
  },
}))

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (
    _auth: unknown,
    _request: Request,
    status: number,
    options?: { details?: Record<string, unknown> },
  ) => {
    auditCalls.push({ status, details: options?.details })
  },
}))

mock.module("#lib/server/config-publisher.ts", () => ({
  ConfigPublisher: {
    publishConfigChanged: () => {
      published += 1
    },
  },
}))

mock.module("#db", () => ({ db: () => makeDb() }))

const { DELETE } = await import("./+server")

async function del(id: string, options?: { csrf?: boolean }): Promise<Response> {
  const headers: Record<string, string> = {}
  if (options?.csrf !== false) headers["x-csrf-token"] = CSRF_TOKEN
  const request = new Request(`https://console.example/api/v1/mcp-grants/${id}`, { method: "DELETE", headers })
  return DELETE({ request, params: { id } } as never)
}

beforeEach(() => {
  fixtures.clear()
  auditCalls.length = 0
  deletes.length = 0
  published = 0
  authResult = {
    tenantId: TENANT,
    userId: "idp:admin",
    email: "admin@ellmgate.invalid",
    roles: ["admins"],
    session: { csrfToken: CSRF_TOKEN },
  }
  csrfFailure = null
  setRows("mcp_server_grant", [])
  setRows("mcp_tool_grant", [])
})

describe("DELETE /api/v1/mcp-grants/[id]", () => {
  test("401 when unauthenticated", async () => {
    authResult = new ApiError(401, "Missing or invalid authentication")
    expect((await del(SERVER_GRANT_ID)).status).toBe(401)
    expect(deletes).toEqual([])
  })

  test("403 when the caller is not an admin", async () => {
    authResult = new ApiError(403, "Insufficient permissions: admin role required")
    expect((await del(SERVER_GRANT_ID)).status).toBe(403)
    expect(deletes).toEqual([])
  })

  test("403 when the CSRF token is absent, before anything is deleted", async () => {
    csrfFailure = new ApiError(403, "CSRF validation failed")
    expect((await del(SERVER_GRANT_ID, { csrf: false })).status).toBe(403)
    expect(deletes).toEqual([])
  })

  test("400 for an id that is not a uuid", async () => {
    for (const id of ["../../etc/passwd", "not-a-uuid", "%2e%2e%2f"]) {
      expect((await del(id)).status).toBe(400)
    }
    expect(deletes).toEqual([])
  })

  test("deletes a server grant and reports it", async () => {
    setRows("mcp_server_grant", [{ id: SERVER_GRANT_ID, tenantId: TENANT, effect: "allow" }])
    const res = await del(SERVER_GRANT_ID)
    expect(res.status).toBe(204)
    expect(deletes[0]).toBe("mcp_server_grant")
    expect(auditCalls[0]?.details?.operation).toBe("mcp.grant.delete")
    expect(auditCalls[0]?.details?.level).toBe("server")
    expect(auditCalls[0]?.details?.change).toEqual({ v: 1, fields: ["effect"], masked: [] })
    expect(published).toBe(1)
  })

  test("falls through to the tool grant table when no server grant matches", async () => {
    setRows("mcp_tool_grant", [{ id: TOOL_GRANT_ID, tenantId: TENANT, effect: "deny" }])
    const res = await del(TOOL_GRANT_ID)
    expect(res.status).toBe(204)
    expect(deletes).toEqual(["mcp_server_grant", "mcp_tool_grant"])
    expect(auditCalls[0]?.details?.level).toBe("tool")
  })

  test("404 for a grant that belongs to another tenant", async () => {
    const res = await del(FOREIGN_GRANT_ID)
    expect(res.status).toBe(404)
    expect(auditCalls).toHaveLength(0)
    expect(published).toBe(0)
  })

  test("404 leaks nothing about whether the id exists elsewhere", async () => {
    const res = await del(FOREIGN_GRANT_ID)
    const body = (await res.json()) as { error: string }
    expect(body.error.message).toBe("Grant not found")
  })
})
