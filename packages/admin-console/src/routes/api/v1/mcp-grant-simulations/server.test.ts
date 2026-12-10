import { beforeEach, describe, expect, mock, test } from "bun:test"
import { readFileSync } from "node:fs"
import { getTableName } from "drizzle-orm"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "11110000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "22220000-0000-4000-8000-000000000002"
const USER_ID = "11110000-0000-4000-8000-0000000000a1"
const ROLE_ID = "11110000-0000-4000-8000-0000000000d1"
const DEPARTMENT_ID = "11110000-0000-4000-8000-0000000000e1"
const PERSONA_ID = "11110000-0000-4000-8000-0000000000f1"
const KEY_ID = "11110000-0000-4000-8000-0000000000f9"
const SERVER_A = "11110000-0000-4000-8000-0000000000b1"
const SERVER_B = "11110000-0000-4000-8000-0000000000b2"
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
        orderBy: () => builder,
        limit: () => builder,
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

function makeRequest(body: unknown, options?: { csrf?: boolean }): Request {
  const headers: Record<string, string> = { "Content-Type": "application/json" }
  if (options?.csrf !== false) headers["x-csrf-token"] = CSRF_TOKEN
  return new Request("https://console.example/api/v1/mcp-grant-simulations", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  })
}

async function post(body: unknown, options?: { csrf?: boolean }): Promise<Response> {
  return POST({ request: makeRequest(body, options) } as never)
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

const MIXED_TOOL_IDS = Array.from({ length: 9 }, (_, index) => `11110000-0000-4000-8000-0000000000${20 + index}`)

function seedMixedGrantSet(): void {
  setRows("user", [
    { id: USER_ID, tenantId: TENANT, idpUserId: "idp:home", email: "home@ellmgate.invalid", enabled: true },
  ])
  setRows("agent_persona", [{ id: PERSONA_ID, tenantId: TENANT, enabled: true }])
  setRows("integration_access_key", [{ id: KEY_ID, tenantId: TENANT, revoked: false, expiresAt: null }])
  setRows("role", [
    { id: ROLE_ID, idpGroupIds: ["group-alpha"], entraGroupIds: [], applicability: "explicit_groups", permissions: {} },
  ])
  setRows("role_subject_assignment", [])
  setRows("user_department_membership", [
    {
      tenantId: TENANT,
      userId: USER_ID,
      departmentId: DEPARTMENT_ID,
      effectiveFrom: new Date("2020-01-01T00:00:00.000Z"),
      effectiveTo: null,
    },
  ])
  setRows("mcp_server", [
    server(SERVER_A),
    server(SERVER_B),
    server("11110000-0000-4000-8000-0000000000b3", { approvalState: "draft" }),
    server("11110000-0000-4000-8000-0000000000b4"),
  ])
  setRows("mcp_tool", [
    tool(MIXED_TOOL_IDS[0] as string, SERVER_A, "read_issue"),
    tool(MIXED_TOOL_IDS[1] as string, SERVER_A, "create_issue"),
    tool(MIXED_TOOL_IDS[2] as string, SERVER_A, "delete_repo"),
    tool(MIXED_TOOL_IDS[3] as string, SERVER_A, "late_arrival", { firstSeenCatalogueVersion: 9 }),
    tool(MIXED_TOOL_IDS[4] as string, SERVER_A, "blocked_tool", { approvalState: "blocked" }),
    tool(MIXED_TOOL_IDS[5] as string, SERVER_A, "drifted_tool", { definitionHash: "b".repeat(64) }),
    tool(MIXED_TOOL_IDS[6] as string, SERVER_B, "search"),
    tool(MIXED_TOOL_IDS[7] as string, SERVER_B, "purge"),
    tool(MIXED_TOOL_IDS[8] as string, "11110000-0000-4000-8000-0000000000b3", "unapproved_server_tool"),
    tool("11110000-0000-4000-8000-0000000000c9", "11110000-0000-4000-8000-0000000000b4", "ungranted_tool"),
  ])
  setRows("mcp_server_grant", [
    grant("sg-default-a", { mcpServerId: SERVER_A, principalType: "tenant_default", effect: "allow" }),
    grant("sg-dept-b", {
      mcpServerId: SERVER_B,
      principalType: "department",
      principalDepartmentId: DEPARTMENT_ID,
      effect: "allow",
    }),
    grant("sg-role-c", {
      mcpServerId: "11110000-0000-4000-8000-0000000000b3",
      principalType: "role",
      principalRoleId: ROLE_ID,
      effect: "allow",
    }),
  ])
  setRows("mcp_tool_grant", [
    grant("tg-deny-delete", {
      mcpToolId: MIXED_TOOL_IDS[2],
      principalType: "role",
      principalRoleId: ROLE_ID,
      effect: "deny",
    }),
    grant("tg-allow-purge", {
      mcpToolId: MIXED_TOOL_IDS[7],
      principalType: "user",
      principalUserId: USER_ID,
      effect: "allow",
    }),
  ])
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
  seedMixedGrantSet()
})

describe("POST /api/v1/mcp-grant-simulations — access control", () => {
  test("401 when unauthenticated", async () => {
    authResult = new ApiError(401, "Missing or invalid authentication")
    const res = await post({ userId: USER_ID })
    expect(res.status).toBe(401)
  })

  test("403 when the caller is not an admin", async () => {
    authResult = new ApiError(403, "Insufficient permissions: admin role required")
    const res = await post({ userId: USER_ID })
    expect(res.status).toBe(403)
  })

  test("403 when the CSRF token is absent", async () => {
    csrfFailure = new ApiError(403, "CSRF validation failed")
    const res = await post({ userId: USER_ID }, { csrf: false })
    expect(res.status).toBe(403)
  })

  test("the answer is scoped to the caller's own tenant, never a supplied one", async () => {
    const res = await post({ userId: USER_ID, tenantId: FOREIGN_TENANT })
    expect(res.status).toBe(400)
  })

  test("403 for a principal that does not exist in this tenant", async () => {
    setRows("user", [])
    const res = await post({ userId: USER_ID })
    expect(res.status).toBe(403)
    const body = (await res.json()) as { code?: string }
    expect(body.error.code).toBe("unknown_principal")
  })

  test("403 for a disabled principal", async () => {
    setRows("user", [{ id: USER_ID, tenantId: TENANT, idpUserId: "idp:home", enabled: false }])
    const res = await post({ userId: USER_ID })
    expect(res.status).toBe(403)
    const body = (await res.json()) as { code?: string }
    expect(body.error.code).toBe("principal_disabled")
  })

  test("responses are never cached", async () => {
    const res = await post({ userId: USER_ID })
    expect(res.headers.get("Cache-Control")).toBe("no-store")
  })

  test("the simulation is audited", async () => {
    await post({ userId: USER_ID })
    expect(auditCalls.length).toBe(1)
    expect(auditCalls[0]?.details?.operation).toBe("mcp.grant.simulate")
    expect(auditCalls[0]?.details?.change).toEqual({ v: 1, fields: [], masked: [] })
  })
})

describe("POST /api/v1/mcp-grant-simulations — input validation", () => {
  test("400 when no subject is supplied", async () => {
    expect((await post({})).status).toBe(400)
  })

  test("400 when more than one subject is supplied, including all three at once", async () => {
    expect((await post({ userId: USER_ID, agentPersonaId: PERSONA_ID })).status).toBe(400)
    expect((await post({ userId: USER_ID, integrationAccessKeyId: KEY_ID })).status).toBe(400)
    expect((await post({ userId: USER_ID, integrationAccessKeyId: KEY_ID, agentPersonaId: PERSONA_ID })).status).toBe(
      400,
    )
  })

  test("400 when a subject id is not a uuid", async () => {
    for (const userId of ["../../etc/passwd", "not-a-uuid", "", null]) {
      expect((await post({ userId })).status).toBe(400)
    }
  })

  test("400 for an unknown field", async () => {
    expect((await post({ userId: USER_ID, deny: true })).status).toBe(400)
  })

  test("400 when mcpServerId is not a uuid", async () => {
    expect((await post({ userId: USER_ID, mcpServerId: "%2e%2e" })).status).toBe(400)
  })
})

describe("POST /api/v1/mcp-grant-simulations — anti-drift against resolveMcpAccess", () => {
  const subjects = [
    { label: "user", body: { userId: USER_ID }, subject: { tenantId: TENANT, kind: "user" as const, userId: USER_ID } },
    {
      label: "user in a group-matched role",
      body: { userId: USER_ID, idpGroups: ["group-alpha"] },
      subject: { tenantId: TENANT, kind: "user" as const, userId: USER_ID, idpGroups: ["group-alpha"] },
    },
    {
      label: "integration access key",
      body: { integrationAccessKeyId: KEY_ID },
      subject: { tenantId: TENANT, kind: "integration_access_key" as const, integrationAccessKeyId: KEY_ID },
    },
    {
      label: "agent persona",
      body: { agentPersonaId: PERSONA_ID },
      subject: { tenantId: TENANT, kind: "agent_persona" as const, agentPersonaId: PERSONA_ID },
    },
  ]

  for (const { label, body, subject } of subjects) {
    test(`every tool decided by the endpoint matches resolveMcpAccess for a ${label}`, async () => {
      const expected = await resolveMcpAccess(subject)
      const res = await post(body)
      expect(res.status).toBe(200)
      const payload = (await res.json()) as {
        data: {
          policyVersion: string
          policySource: string
          allowedTools: Array<{
            wireName: string
            mcpServerId: string
            decidedByGrantId: string | null
            decidedByPrincipalType: string | null
          }>
          deniedTools: Array<{ wireName: string; reason: string; decidedByGrantId: string | null }>
          servers: Array<{ mcpServerId: string; allowedTools: string[] }>
        }
      }

      expect(payload.data.policyVersion).toBe(expected.policyVersion)
      expect(payload.data.policySource).toBe(expected.policySource)

      const liveTools = (fixtures.get("mcp_tool") ?? []).filter((row) => row.removedAt === null)
      const decided = [...payload.data.allowedTools, ...payload.data.deniedTools].map((entry) => entry.wireName)
      expect(decided.length).toBe(liveTools.length)
      expect(new Set(decided).size).toBe(liveTools.length)

      expect(payload.data.allowedTools.map((entry) => entry.wireName)).toEqual(
        expected.allowedTools.map((entry) => entry.wireName),
      )
      expect(payload.data.deniedTools.map((entry) => entry.wireName)).toEqual(
        expected.deniedTools.map((entry) => entry.wireName),
      )

      for (const [index, allowed] of payload.data.allowedTools.entries()) {
        const source = expected.allowedTools[index]
        expect(allowed.mcpServerId).toBe(source?.mcpServerId as string)
        expect(allowed.decidedByGrantId).toBe(source?.decidedByGrantId ?? null)
        expect(allowed.decidedByPrincipalType).toBe(source?.decidedByPrincipalType ?? null)
      }

      for (const [index, denied] of payload.data.deniedTools.entries()) {
        const source = expected.deniedTools[index]
        expect(denied.reason).toBe(source?.reason as string)
        expect(denied.decidedByGrantId).toBe(source?.decidedByGrantId ?? null)
      }

      expect(payload.data.servers.map((entry) => entry.mcpServerId)).toEqual(
        expected.servers.map((entry) => entry.mcpServerId),
      )
    })
  }

  test("the mixed grant set really does exercise every deny reason the resolver can produce", async () => {
    const res = await post({ userId: USER_ID, idpGroups: ["group-alpha"] })
    const payload = (await res.json()) as { data: { deniedTools: Array<{ reason: string }> } }
    const reasons = new Set(payload.data.deniedTools.map((entry) => entry.reason))
    expect(reasons).toContain("explicit_deny")
    expect(reasons).toContain("not_in_pin")
    expect(reasons).toContain("tool_blocked")
    expect(reasons).toContain("definition_drift")
    expect(reasons).toContain("server_not_approved")
    expect(reasons).toContain("no_grant")
  })

  test("filtering by server narrows the answer without changing any verdict", async () => {
    const all = (await (await post({ userId: USER_ID })).json()) as {
      data: {
        allowedTools: Array<{ wireName: string; mcpServerId: string }>
        deniedTools: Array<{ wireName: string; mcpServerId: string; reason: string }>
      }
    }
    const scoped = (await (await post({ userId: USER_ID, mcpServerId: SERVER_A })).json()) as {
      data: {
        allowedTools: Array<{ wireName: string; mcpServerId: string }>
        deniedTools: Array<{ wireName: string; reason: string }>
      }
    }

    expect(scoped.data.allowedTools.every((entry) => entry.mcpServerId === SERVER_A)).toBe(true)
    expect(scoped.data.allowedTools.map((entry) => entry.wireName)).toEqual(
      all.data.allowedTools.filter((entry) => entry.mcpServerId === SERVER_A).map((entry) => entry.wireName),
    )
    for (const denied of scoped.data.deniedTools) {
      const source = all.data.deniedTools.find((entry) => entry.wireName === denied.wireName)
      expect(denied.reason).toBe(source?.reason as string)
    }
  })

  test("a new principal with no grant at all sees zero servers through the endpoint", async () => {
    setRows("mcp_server_grant", [])
    setRows("mcp_tool_grant", [])
    setRows("user_department_membership", [])
    const res = await post({ userId: USER_ID })
    const payload = (await res.json()) as { data: { servers: unknown[]; allowedTools: unknown[] } }
    expect(payload.data.servers).toEqual([])
    expect(payload.data.allowedTools).toEqual([])
  })

  test("the endpoint contains no policy vocabulary of its own", () => {
    const source = readFileSync(new URL("./+server.ts", import.meta.url), "utf8")
    expect(source).toContain("resolveMcpAccess")
    for (const term of ["explicit_deny", "no_grant", "not_in_pin", "mcpServerGrantTable", "mcpToolGrantTable"]) {
      expect(source).not.toContain(term)
    }
  })
})
