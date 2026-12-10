import { beforeEach, describe, expect, mock, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { getTableName } from "drizzle-orm"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "11110000-0000-4000-8000-000000000001"
const USER_ID = "11110000-0000-4000-8000-0000000000a1"
const PERSONA_ID = "11110000-0000-4000-8000-0000000000f1"
const KEY_ID = "11110000-0000-4000-8000-0000000000f9"
const SERVER_A = "11110000-0000-4000-8000-0000000000b1"
const SERVER_B = "11110000-0000-4000-8000-0000000000b2"
const FOREIGN_SERVER = "22220000-0000-4000-8000-0000000000b3"
const TOOL_A1 = "11110000-0000-4000-8000-0000000000c1"
const TOOL_A2 = "11110000-0000-4000-8000-0000000000c2"
const TOOL_B1 = "11110000-0000-4000-8000-0000000000c3"
const HASH = "a".repeat(64)
const CSRF_TOKEN = "csrf-token-abc"

type Row = Record<string, unknown>

const fixtures = new Map<string, Row[]>()
const auditCalls: Array<{ status: number; details?: Record<string, unknown> }> = []

function setRows(table: string, rows: Row[]): void {
  fixtures.set(table, rows)
}

function makeDb() {
  return {
    select(projection?: Record<string, unknown>) {
      let tableName = ""
      const builder: Record<string, unknown> = {
        from(table: unknown) {
          tableName = getTableName(table as never)
          return builder
        },
        where: () => builder,
        limit: () => builder,
        orderBy: () => builder,
        then(resolve: (rows: Row[]) => unknown) {
          const rows = (fixtures.get(tableName) ?? []).map((row) => {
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

mock.module("#db", () => ({
  db: () => makeDb(),
  withTenantDbTransaction: async (_tenantId: string, fn: (tx: ReturnType<typeof makeDb>) => Promise<unknown>) =>
    fn(makeDb()),
}))

const { POST } = await import("./+server")
const { resolveMcpAccess } = await import("#lib/server/mcp-access.ts")

async function post(body: unknown, options?: { csrf?: boolean; id?: string }): Promise<Response> {
  const headers: Record<string, string> = { "Content-Type": "application/json" }
  if (options?.csrf !== false) headers["x-csrf-token"] = CSRF_TOKEN
  const id = options?.id ?? SERVER_A
  const request = new Request(`https://console.example/api/v1/mcp-servers/${id}/simulations`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  })
  return POST({ request, params: { id } } as never)
}

function server(id: string, overrides: Row = {}): Row {
  return {
    id,
    tenantId: TENANT,
    name: `server-${id.slice(-2)}`,
    slug: `server-${id.slice(-2)}`,
    enabled: true,
    approvalState: "approved",
    credentialMode: "none",
    ...overrides,
  }
}

function tool(id: string, serverId: string, name: string, overrides: Row = {}): Row {
  return {
    id,
    tenantId: TENANT,
    mcpServerId: serverId,
    capabilityType: "tool",
    toolName: name,
    wireName: `${serverId.slice(-2)}__${name}`,
    definitionHash: HASH,
    approvedDefinitionHash: HASH,
    approvalState: "approved",
    driftDetectedAt: null,
    removedAt: null,
    firstSeenCatalogueVersion: 1,
    readOnlyHint: null,
    destructiveHint: null,
    severityOverride: null,
    ...overrides,
  }
}

function grant(id: string, overrides: Row): Row {
  return {
    id,
    tenantId: TENANT,
    principalType: "tenant_default",
    principalUserId: null,
    principalRoleId: null,
    principalDepartmentId: null,
    principalAgentPersonaId: null,
    principalIntegrationAccessKeyId: null,
    effect: "allow",
    enabled: true,
    pinnedCatalogueHash: HASH,
    pinnedCatalogueVersion: 4,
    ...overrides,
  }
}

beforeEach(() => {
  fixtures.clear()
  auditCalls.length = 0
  authResult = {
    tenantId: TENANT,
    userId: "idp:admin",
    email: "admin@ellmgate.invalid",
    roles: ["admins"],
    session: { csrfToken: CSRF_TOKEN },
  }
  csrfFailure = null
  setRows("user", [{ id: USER_ID, tenantId: TENANT, idpUserId: "idp:home", enabled: true }])
  setRows("agent_persona", [{ id: PERSONA_ID, tenantId: TENANT, enabled: true }])
  setRows("integration_access_key", [{ id: KEY_ID, tenantId: TENANT, revoked: false, expiresAt: null }])
  setRows("role", [])
  setRows("role_subject_assignment", [])
  setRows("user_department_membership", [])
  setRows("mcp_server", [server(SERVER_A), server(SERVER_B)])
  setRows("mcp_tool", [
    tool(TOOL_A1, SERVER_A, "create_issue"),
    tool(TOOL_A2, SERVER_A, "delete_repo"),
    tool(TOOL_B1, SERVER_B, "search"),
  ])
  setRows("mcp_server_grant", [grant("sg-a", { mcpServerId: SERVER_A, principalType: "tenant_default" })])
  setRows("mcp_tool_grant", [
    grant("tg-deny", {
      mcpToolId: TOOL_A2,
      principalType: "user",
      principalUserId: USER_ID,
      effect: "deny",
    }),
  ])
})

describe("POST /api/v1/mcp-servers/[id]/simulations — access control", () => {
  test("401 when unauthenticated", async () => {
    authResult = new ApiError(401, "Missing or invalid authentication")
    expect((await post({ userId: USER_ID })).status).toBe(401)
  })

  test("403 when the caller is not an admin", async () => {
    authResult = new ApiError(403, "Insufficient permissions: admin role required")
    expect((await post({ userId: USER_ID })).status).toBe(403)
  })

  test("403 when the CSRF token is absent", async () => {
    csrfFailure = new ApiError(403, "CSRF validation failed")
    expect((await post({ userId: USER_ID }, { csrf: false })).status).toBe(403)
  })

  test("400 for a server id that is not a uuid", async () => {
    expect((await post({ userId: USER_ID }, { id: "../../etc/passwd" })).status).toBe(400)
  })

  test("404 for a server belonging to another tenant", async () => {
    setRows("mcp_server", [])
    expect((await post({ userId: USER_ID }, { id: FOREIGN_SERVER })).status).toBe(404)
  })

  test("400 when no subject or more than one subject is supplied", async () => {
    expect((await post({})).status).toBe(400)
    expect((await post({ userId: USER_ID, agentPersonaId: PERSONA_ID })).status).toBe(400)
    expect((await post({ userId: USER_ID, integrationAccessKeyId: KEY_ID, agentPersonaId: PERSONA_ID })).status).toBe(
      400,
    )
  })

  test("400 for an unknown field or a non-uuid subject", async () => {
    expect((await post({ userId: USER_ID, mcpServerId: SERVER_B })).status).toBe(400)
    expect((await post({ userId: "nope" })).status).toBe(400)
  })

  test("responses are never cached and the simulation is audited", async () => {
    const res = await post({ userId: USER_ID })
    expect(res.headers.get("Cache-Control")).toBe("no-store")
    expect(auditCalls[0]?.details?.operation).toBe("mcp.grant.simulate")
    expect(auditCalls[0]?.details?.change).toEqual({ v: 1, fields: [], masked: [] })
  })
})

describe("POST /api/v1/mcp-servers/[id]/simulations — agrees with resolveMcpAccess", () => {
  test("every tool on the named server matches the resolver, verdict and deciding grant alike", async () => {
    const expected = await resolveMcpAccess({ tenantId: TENANT, kind: "user", userId: USER_ID })
    const res = await post({ userId: USER_ID })
    expect(res.status).toBe(200)
    const payload = (await res.json()) as {
      data: {
        allowedTools: Array<{ wireName: string; decidedByGrantId: string | null }>
        deniedTools: Array<{ wireName: string; reason: string; decidedByGrantId: string | null }>
      }
    }

    const expectedAllowed = expected.allowedTools.filter((entry) => entry.mcpServerId === SERVER_A)
    const expectedDenied = expected.deniedTools.filter((entry) => entry.mcpServerId === SERVER_A)

    expect(payload.data.allowedTools.map((entry) => entry.wireName)).toEqual(
      expectedAllowed.map((entry) => entry.wireName),
    )
    expect(payload.data.deniedTools.map((entry) => entry.wireName)).toEqual(
      expectedDenied.map((entry) => entry.wireName),
    )
    for (const [index, denied] of payload.data.deniedTools.entries()) {
      expect(denied.reason).toBe(expectedDenied[index]?.reason as string)
      expect(denied.decidedByGrantId).toBe(expectedDenied[index]?.decidedByGrantId ?? null)
    }

    const serverTools = (fixtures.get("mcp_tool") ?? []).filter((row) => row.mcpServerId === SERVER_A)
    expect(payload.data.allowedTools.length + payload.data.deniedTools.length).toBe(serverTools.length)
  })

  test("names no tool from another server", async () => {
    const res = await post({ userId: USER_ID })
    const payload = (await res.json()) as {
      data: { allowedTools: Array<{ wireName: string }>; deniedTools: Array<{ wireName: string }> }
    }
    const names = [...payload.data.allowedTools, ...payload.data.deniedTools].map((entry) => entry.wireName)
    expect(names).not.toContain("b2__search")
  })

  test("explains the deciding grant per tool", async () => {
    const res = await post({ userId: USER_ID })
    const payload = (await res.json()) as {
      data: {
        allowedTools: Array<{ wireName: string; decidedByGrantId: string | null; decidedByPrincipalType: string }>
        deniedTools: Array<{ wireName: string; reason: string; decidedByGrantId: string | null }>
      }
    }
    expect(payload.data.allowedTools[0]?.decidedByGrantId).toBe("sg-a")
    expect(payload.data.allowedTools[0]?.decidedByPrincipalType).toBe("tenant_default")
    expect(payload.data.deniedTools[0]?.reason).toBe("explicit_deny")
    expect(payload.data.deniedTools[0]?.decidedByGrantId).toBe("tg-deny")
  })

  test("the endpoint holds no policy vocabulary of its own", () => {
    const here = (import.meta as ImportMeta & { dir: string }).dir
    const source = readFileSync(join(here, "+server.ts"), "utf8")
    expect(source).toContain("resolveMcpAccess")
    for (const term of ["explicit_deny", "no_grant", "not_in_pin", "mcpServerGrantTable", "mcpToolGrantTable"]) {
      expect(source).not.toContain(term)
    }
  })
})
