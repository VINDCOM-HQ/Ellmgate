import { beforeEach, describe, expect, mock, test } from "bun:test"
import { getTableName, type SQL } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "11110000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "22220000-0000-4000-8000-000000000002"
const USER_ID = "11110000-0000-4000-8000-0000000000a1"
const ROLE_ID = "11110000-0000-4000-8000-0000000000d1"
const DEPARTMENT_ID = "11110000-0000-4000-8000-0000000000e1"
const PERSONA_ID = "11110000-0000-4000-8000-0000000000f1"
const KEY_ID = "11110000-0000-4000-8000-0000000000f9"
const SERVER_A = "11110000-0000-4000-8000-0000000000b1"
const FOREIGN_SERVER = "22220000-0000-4000-8000-0000000000b2"
const TOOL_A1 = "11110000-0000-4000-8000-0000000000c1"
const TOOL_A2 = "11110000-0000-4000-8000-0000000000c2"
const FOREIGN_TOOL = "22220000-0000-4000-8000-0000000000c3"
const HASH = "a".repeat(64)
const CSRF_TOKEN = "csrf-token-abc"

type Row = Record<string, unknown>

const fixtures = new Map<string, Row[]>()
const auditCalls: Array<{ status: number; details?: Record<string, unknown> }> = []
const inserts: Array<{ table: string; values: unknown }> = []
const deletes: string[] = []
const deleteFilters: Array<{ table: string; sql: string; params: unknown[] }> = []
const dialect = new PgDialect()
let published = 0

function setRows(table: string, rows: Row[]): void {
  fixtures.set(table, rows)
}

function rowsFor(table: string): Row[] {
  return fixtures.get(table) ?? []
}

function makeDb() {
  const api = {
    select(projection?: Record<string, unknown>) {
      let tableName = ""
      const builder: Record<string, unknown> = {
        from(table: unknown) {
          tableName = getTableName(table as never)
          return builder
        },
        where: () => builder,
        orderBy: () => builder,
        limit: () => builder,
        then(resolve: (rows: Row[]) => unknown) {
          const rows = rowsFor(tableName).map((row) => {
            if (!projection) return { ...row }
            const picked: Row = {}
            for (const key of Object.keys(projection)) picked[key] = row[key]
            return picked
          })
          return Promise.resolve(resolve(rows))
        },
      }
      return builder
    },
    insert(table: unknown) {
      const tableName = getTableName(table as never)
      return {
        values(values: unknown) {
          inserts.push({ table: tableName, values })
          const materialised = (Array.isArray(values) ? values : [values]).map((value, index) => ({
            id: `new-${tableName}-${index}`,
            ...(value as Row),
          }))
          return {
            returning: async () => materialised,
            then: (resolve: (rows: Row[]) => unknown) => Promise.resolve(resolve(materialised)),
          }
        },
      }
    },
    delete(table: unknown) {
      const tableName = getTableName(table as never)
      deletes.push(tableName)
      return {
        where: (condition: SQL) => {
          const rendered = dialect.sqlToQuery(condition)
          deleteFilters.push({ table: tableName, sql: rendered.sql, params: rendered.params })
          return {
            returning: async () => rowsFor(tableName),
            then: (resolve: (rows: Row[]) => unknown) => Promise.resolve(resolve(rowsFor(tableName))),
          }
        },
      }
    },
    transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(api),
  }
  return api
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
  requireAuth: async () => {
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

mock.module("#db", () => ({
  db: () => makeDb(),
  withTenantDbTransaction: async (tenantId: string, callback: (tx: ReturnType<typeof makeDb>) => Promise<unknown>) => {
    expect(tenantId).toBeTruthy()
    return callback(makeDb())
  },
}))

const { GET, PATCH } = await import("./+server")

function makeRequest(method: string, body?: unknown, options?: { csrf?: boolean; query?: string }): Request {
  const headers: Record<string, string> = { "Content-Type": "application/json" }
  if (options?.csrf !== false) headers["x-csrf-token"] = CSRF_TOKEN
  return new Request(`https://console.example/api/v1/mcp-grants${options?.query ?? ""}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

async function put(body: unknown, options?: { csrf?: boolean }): Promise<Response> {
  const request = makeRequest("PATCH", body, options)
  return PATCH({ request, url: new URL(request.url) } as never)
}

async function get(query?: string): Promise<Response> {
  const request = makeRequest("GET", undefined, { query })
  return GET({ request, url: new URL(request.url) } as never)
}

function validBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    principal: { principalType: "user", principalId: USER_ID },
    mcpServerId: SERVER_A,
    serverEffect: "allow",
    pinnedCatalogueVersion: 4,
    toolGrants: [{ mcpToolId: TOOL_A1, effect: "allow" }],
    ...overrides,
  }
}

beforeEach(() => {
  fixtures.clear()
  auditCalls.length = 0
  inserts.length = 0
  deletes.length = 0
  deleteFilters.length = 0
  published = 0
  authResult = {
    tenantId: TENANT,
    userId: "idp:admin",
    email: "admin@ellmgate.invalid",
    roles: ["admins"],
    session: { csrfToken: CSRF_TOKEN },
  }
  csrfFailure = null
  setRows("user", [{ id: USER_ID, tenantId: TENANT, enabled: true }])
  setRows("role", [{ id: ROLE_ID, tenantId: TENANT }])
  setRows("department", [{ id: DEPARTMENT_ID, tenantId: TENANT }])
  setRows("agent_persona", [{ id: PERSONA_ID, tenantId: TENANT }])
  setRows("integration_access_key", [{ id: KEY_ID, tenantId: TENANT }])
  setRows("mcp_server", [{ id: SERVER_A, tenantId: TENANT, name: "github", slug: "github" }])
  setRows("mcp_server_discovery", [
    { tenantId: TENANT, mcpServerId: SERVER_A, catalogueHash: HASH, catalogueVersion: 4 },
  ])
  setRows("mcp_tool", [
    { id: TOOL_A1, tenantId: TENANT, mcpServerId: SERVER_A, wireName: "github__create_issue", removedAt: null },
    { id: TOOL_A2, tenantId: TENANT, mcpServerId: SERVER_A, wireName: "github__delete_repo", removedAt: null },
  ])
  setRows("mcp_server_grant", [])
  setRows("mcp_tool_grant", [])
})

describe("mcp-grants — access control", () => {
  test("401 when unauthenticated", async () => {
    authResult = new ApiError(401, "Missing or invalid authentication")
    expect((await put(validBody())).status).toBe(401)
    expect((await get()).status).toBe(401)
    expect(inserts).toEqual([])
  })

  test("403 when the caller is not an admin", async () => {
    authResult = new ApiError(403, "Insufficient permissions: admin role required")
    expect((await put(validBody())).status).toBe(403)
    expect(inserts).toEqual([])
  })

  test("403 when the CSRF token is absent, before anything is written", async () => {
    csrfFailure = new ApiError(403, "CSRF validation failed")
    const res = await put(validBody(), { csrf: false })
    expect(res.status).toBe(403)
    expect(inserts).toEqual([])
    expect(deletes).toEqual([])
  })
})

describe("PATCH /api/v1/mcp-grants — input validation", () => {
  test("400 for an unknown field", async () => {
    expect((await put(validBody({ enabled: false }))).status).toBe(400)
  })

  test("a deny can never be authored disabled, because the wire has no enabled field", async () => {
    const res = await put(validBody({ serverEffect: "deny", enabled: false }))
    expect(res.status).toBe(400)
    expect(inserts).toEqual([])
  })

  test("400 for an effect outside allow, deny and inherit", async () => {
    expect((await put(validBody({ serverEffect: "unspecified" }))).status).toBe(400)
    expect((await put(validBody({ serverEffect: "" }))).status).toBe(400)
  })

  test("400 for a tool effect outside allow and deny", async () => {
    expect((await put(validBody({ toolGrants: [{ mcpToolId: TOOL_A1, effect: "inherit" }] }))).status).toBe(400)
  })

  test("400 for a principal type that is not one of the six", async () => {
    expect((await put(validBody({ principal: { principalType: "everyone" } }))).status).toBe(400)
  })

  test("400 when a non tenant_default principal carries no id", async () => {
    expect((await put(validBody({ principal: { principalType: "user" } }))).status).toBe(400)
  })

  test("400 when tenant_default carries an id", async () => {
    expect(
      (await put(validBody({ principal: { principalType: "tenant_default", principalId: USER_ID } }))).status,
    ).toBe(400)
  })

  test("400 for path traversal or a non-uuid in any id", async () => {
    expect((await put(validBody({ mcpServerId: "../../etc/passwd" }))).status).toBe(400)
    expect(
      (await put(validBody({ principal: { principalType: "user", principalId: "../../etc/passwd" } }))).status,
    ).toBe(400)
    expect((await put(validBody({ toolGrants: [{ mcpToolId: "nope", effect: "allow" }] }))).status).toBe(400)
  })

  test("400 for a negative or oversized catalogue pin", async () => {
    expect((await put(validBody({ pinnedCatalogueVersion: -1 }))).status).toBe(400)
    expect((await put(validBody({ pinnedCatalogueVersion: 1.5 }))).status).toBe(400)
  })

  test("400 when the same tool appears twice", async () => {
    const res = await put(
      validBody({
        toolGrants: [
          { mcpToolId: TOOL_A1, effect: "allow" },
          { mcpToolId: TOOL_A1, effect: "deny" },
        ],
      }),
    )
    expect(res.status).toBe(400)
  })

  test("400 for more than 512 tool grants", async () => {
    const toolGrants = Array.from({ length: 513 }, (_, index) => ({
      mcpToolId: `11110000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      effect: "allow",
    }))
    expect((await put(validBody({ toolGrants }))).status).toBe(400)
  })

  test("400 for an over-long reason", async () => {
    expect((await put(validBody({ reason: "x".repeat(513) }))).status).toBe(400)
  })
})

describe("PATCH /api/v1/mcp-grants — foreign-tenant negative controls", () => {
  test("404 for a server belonging to another tenant", async () => {
    setRows("mcp_server", [])
    const res = await put(validBody({ mcpServerId: FOREIGN_SERVER }))
    expect(res.status).toBe(404)
    expect(inserts).toEqual([])
  })

  test("404 for a principal belonging to another tenant", async () => {
    setRows("user", [])
    const res = await put(validBody())
    expect(res.status).toBe(404)
    expect(inserts).toEqual([])
  })

  test("409 for a tool that does not belong to the named server", async () => {
    setRows("mcp_tool", [{ id: FOREIGN_TOOL, tenantId: FOREIGN_TENANT, mcpServerId: FOREIGN_SERVER, removedAt: null }])
    const res = await put(validBody({ toolGrants: [{ mcpToolId: FOREIGN_TOOL, effect: "allow" }] }))
    expect(res.status).toBe(409)
    expect(inserts).toEqual([])
  })

  test("the written rows always carry the caller's own tenant", async () => {
    await put(validBody())
    for (const entry of inserts) {
      const values = Array.isArray(entry.values) ? entry.values : [entry.values]
      for (const value of values) {
        expect((value as Row).tenantId).toBe(TENANT)
      }
    }
  })
})

describe("PATCH /api/v1/mcp-grants — catalogue pinning", () => {
  test("422 when the pin the admin saw is stale, naming the current version", async () => {
    setRows("mcp_server_discovery", [
      { tenantId: TENANT, mcpServerId: SERVER_A, catalogueHash: HASH, catalogueVersion: 7 },
    ])
    const res = await put(validBody({ pinnedCatalogueVersion: 4 }))
    expect(res.status).toBe(422)
    const body = (await res.json()) as { error: string; code?: string }
    expect(body.error.code).toBe("stale_catalogue_pin")
    expect(body.error.message).toContain("7")
    expect(inserts).toEqual([])
  })

  test("422 when the server has never been discovered, so there is nothing to pin", async () => {
    setRows("mcp_server_discovery", [])
    const res = await put(validBody({ pinnedCatalogueVersion: 0 }))
    expect(res.status).toBe(422)
    expect(inserts).toEqual([])
  })

  test("an allow records the hash the admin saw", async () => {
    await put(validBody())
    const serverGrant = inserts.find((entry) => entry.table === "mcp_server_grant")
    expect((serverGrant?.values as Row).pinnedCatalogueHash).toBe(HASH)
    expect((serverGrant?.values as Row).pinnedCatalogueVersion).toBe(4)
  })

  test("a deny needs no live catalogue, because a deny is never bounded by a pin", async () => {
    setRows("mcp_server_discovery", [])
    const res = await put(validBody({ serverEffect: "deny", pinnedCatalogueVersion: 0, toolGrants: [] }))
    expect(res.status).toBe(200)
    const serverGrant = inserts.find((entry) => entry.table === "mcp_server_grant")
    expect((serverGrant?.values as Row).effect).toBe("deny")
    expect((serverGrant?.values as Row).enabled).toBe(true)
  })
})

describe("PATCH /api/v1/mcp-grants — whole-principal replace", () => {
  test("writes the server grant and the tool grants for the named principal", async () => {
    const res = await put(
      validBody({
        toolGrants: [
          { mcpToolId: TOOL_A1, effect: "allow" },
          { mcpToolId: TOOL_A2, effect: "deny" },
        ],
      }),
    )
    expect(res.status).toBe(200)
    expect(deletes).toContain("mcp_server_grant")
    expect(deletes).toContain("mcp_tool_grant")
    expect(inserts.filter((entry) => entry.table === "mcp_server_grant")).toHaveLength(1)
    const toolInsert = inserts.find((entry) => entry.table === "mcp_tool_grant")
    expect(Array.isArray(toolInsert?.values)).toBe(true)
    expect((toolInsert?.values as Row[]).length).toBe(2)
  })

  test("replacing one department's grant deletes only that department's rows", async () => {
    const res = await put(validBody({ principal: { principalType: "department", principalId: DEPARTMENT_ID } }))
    expect(res.status).toBe(200)
    const filters = deleteFilters.filter(
      (entry) => entry.table === "mcp_server_grant" || entry.table === "mcp_tool_grant",
    )
    expect(filters.map((entry) => entry.table).sort()).toEqual(["mcp_server_grant", "mcp_tool_grant"])
    for (const filter of filters) {
      expect(filter.sql).toMatch(/"principal_department_id" = \$\d+/)
      expect(filter.params).toContain(DEPARTMENT_ID)
      expect(filter.params).toContain(TENANT)
    }
  })

  test("every principal type scopes the delete to its own id column", async () => {
    const cases = [
      { principal: { principalType: "user", principalId: USER_ID }, column: "principal_user_id", id: USER_ID },
      { principal: { principalType: "role", principalId: ROLE_ID }, column: "principal_role_id", id: ROLE_ID },
      {
        principal: { principalType: "agent_persona", principalId: PERSONA_ID },
        column: "principal_agent_persona_id",
        id: PERSONA_ID,
      },
      {
        principal: { principalType: "integration_access_key", principalId: KEY_ID },
        column: "principal_integration_access_key_id",
        id: KEY_ID,
      },
    ]
    for (const entry of cases) {
      deleteFilters.length = 0
      const res = await put(validBody({ principal: entry.principal }))
      expect(res.status).toBe(200)
      const serverFilter = deleteFilters.find((filter) => filter.table === "mcp_server_grant")
      expect(serverFilter?.sql).toContain(`"${entry.column}" = $`)
      expect(serverFilter?.params).toContain(entry.id)
    }
  })

  test("the tenant default delete matches only the row with no principal id", async () => {
    const res = await put(validBody({ principal: { principalType: "tenant_default" } }))
    expect(res.status).toBe(200)
    const serverFilter = deleteFilters.find((filter) => filter.table === "mcp_server_grant")
    for (const column of [
      "principal_user_id",
      "principal_role_id",
      "principal_department_id",
      "principal_agent_persona_id",
      "principal_integration_access_key_id",
    ]) {
      expect(serverFilter?.sql).toContain(`"${column}" is null`)
    }
  })

  test("every written grant is enabled, so a disabled deny is unreachable through the API", async () => {
    await put(
      validBody({
        serverEffect: "deny",
        toolGrants: [
          { mcpToolId: TOOL_A1, effect: "deny" },
          { mcpToolId: TOOL_A2, effect: "allow" },
        ],
      }),
    )
    for (const entry of inserts) {
      const values = Array.isArray(entry.values) ? entry.values : [entry.values]
      for (const value of values) expect((value as Row).enabled).toBe(true)
    }
  })

  test("inherit deletes the server row and stores no third value", async () => {
    const res = await put(validBody({ serverEffect: "inherit", toolGrants: [] }))
    expect(res.status).toBe(200)
    expect(inserts.filter((entry) => entry.table === "mcp_server_grant")).toHaveLength(0)
    expect(deletes).toContain("mcp_server_grant")
  })

  test("records the authoring admin and the policy version on every row", async () => {
    await put(validBody({ reason: "approved at CAB-2026-09" }))
    const serverGrant = inserts.find((entry) => entry.table === "mcp_server_grant")?.values as Row
    expect(serverGrant.createdByEmail).toBe("admin@ellmgate.invalid")
    expect(serverGrant.policyVersion).toBe("mcp-grant-v1")
    expect(serverGrant.reason).toBe("approved at CAB-2026-09")
  })

  test("audits the change with counts and never the tool arguments", async () => {
    await put(
      validBody({
        toolGrants: [
          { mcpToolId: TOOL_A1, effect: "allow" },
          { mcpToolId: TOOL_A2, effect: "deny" },
        ],
      }),
    )
    expect(auditCalls).toHaveLength(1)
    expect(auditCalls[0]?.status).toBe(200)
    expect(auditCalls[0]?.details?.operation).toBe("mcp.grant.set")
    expect(auditCalls[0]?.details?.allowCount).toBe(2)
    expect(auditCalls[0]?.details?.denyCount).toBe(1)
    const change = auditCalls[0]?.details?.change as { fields: string[]; masked: string[] } | undefined
    expect(change?.fields).toContain("toolGrants")
    expect(change?.masked).toEqual([])
    expect(JSON.stringify(auditCalls)).not.toContain(TOOL_A1)
  })

  test("republishes the config so a revoked principal loses its inventory", async () => {
    await put(validBody())
    expect(published).toBe(1)
  })

  test("accepts every one of the six principal types", async () => {
    const cases = [
      { principalType: "tenant_default" },
      { principalType: "user", principalId: USER_ID },
      { principalType: "role", principalId: ROLE_ID },
      { principalType: "department", principalId: DEPARTMENT_ID },
      { principalType: "agent_persona", principalId: PERSONA_ID },
      { principalType: "integration_access_key", principalId: KEY_ID },
    ]
    for (const principal of cases) {
      inserts.length = 0
      const res = await put(validBody({ principal }))
      expect(res.status).toBe(200)
      const written = inserts.find((entry) => entry.table === "mcp_server_grant")?.values as Row
      expect(written.principalType).toBe(principal.principalType)
    }
  })
})

describe("GET /api/v1/mcp-grants", () => {
  test("lists the tenant's server grants and tool grants as separate paged collections", async () => {
    setRows("mcp_server_grant", [{ id: "sg-1", tenantId: TENANT, mcpServerId: SERVER_A, effect: "allow" }])
    setRows("mcp_tool_grant", [{ id: "tg-1", tenantId: TENANT, mcpToolId: TOOL_A1, effect: "deny" }])
    const servers = await get("?kind=server")
    expect(servers.status).toBe(200)
    const serverBody = (await servers.json()) as { data: { id: string }[]; nextCursor: string | null }
    expect(serverBody.data.map((row) => row.id)).toEqual(["sg-1"])
    expect(serverBody.nextCursor).toBeNull()
    const tools = (await (await get("?kind=tool")).json()) as { data: { id: string }[]; nextCursor: string | null }
    expect(tools.data.map((row) => row.id)).toEqual(["tg-1"])
  })

  test("pages with an opaque cursor scoped to the list it came from", async () => {
    setRows(
      "mcp_server_grant",
      ["sg-1", "sg-2", "sg-3"].map((id) => ({ id, tenantId: TENANT, mcpServerId: SERVER_A, effect: "allow" })),
    )
    const first = (await (await get("?kind=server&limit=2")).json()) as {
      data: { id: string }[]
      nextCursor: string | null
    }
    expect(first.data.map((row) => row.id)).toEqual(["sg-1", "sg-2"])
    expect(first.nextCursor).not.toBeNull()
    const second = (await (await get(`?kind=server&limit=2&cursor=${first.nextCursor}`)).json()) as {
      data: { id: string }[]
      nextCursor: string | null
    }
    expect(second.data.map((row) => row.id)).toEqual(["sg-3"])
    expect(second.nextCursor).toBeNull()
    const crossed = await get(`?kind=tool&limit=2&cursor=${first.nextCursor}`)
    expect(crossed.status).toBe(400)
    expect(((await crossed.json()) as { error: { code: string } }).error.code).toBe("invalid_cursor")
  })

  test("400 without a kind, or with an unknown kind", async () => {
    expect((await get()).status).toBe(400)
    expect((await get("?kind=everything")).status).toBe(400)
  })

  test("400 for a filter that is not a uuid", async () => {
    expect((await get("?kind=server&mcpServerId=../../etc/passwd")).status).toBe(400)
    expect((await get("?kind=server&principalId=nope")).status).toBe(400)
  })

  test("400 for an unknown principal type filter, an offset or a limit out of range", async () => {
    expect((await get("?kind=server&principalType=everyone")).status).toBe(400)
    expect((await get("?kind=server&offset=10")).status).toBe(400)
    expect((await get("?kind=server&limit=501")).status).toBe(400)
  })

  test("reads are never cached", async () => {
    const res = await get("?kind=server")
    expect(res.headers.get("Cache-Control")).toBe("no-store")
  })
})
