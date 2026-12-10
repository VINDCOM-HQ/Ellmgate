import { beforeEach, describe, expect, test, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const FOREIGN_TENANT = "b0000000-0000-1000-8000-000000000002"
const SERVER_ID = "c0000000-0000-1000-8000-000000000003"
const OTHER_SERVER_ID = "e0000000-0000-1000-8000-000000000005"
const CSRF_TOKEN = "csrf-token-abc"
const OBSERVER_TOKEN = "Bearer observer-secret-value"

interface AuthDouble {
  tenantId: string
  userId: string
  email: string
  roles: string[]
  session: { csrfToken: string } | null
}

let authResult: AuthDouble | Error
let csrfFailure: Error | null
let discoveryOutcome: Record<string, unknown>
let discoveryRecord: Record<string, unknown> | null
const auditCalls: Array<{ status: number; details?: Record<string, unknown> }> = []
const discoveryCalls: Array<Record<string, unknown>> = []
const recordReads: Array<{ tenantId: string; serverId: string }> = []

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => {
    if (authResult instanceof Error) throw authResult
    return authResult
  },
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

mock.module("#lib/server/mcp-discovery.ts", () => ({
  runMcpDiscovery: async (input: Record<string, unknown>) => {
    discoveryCalls.push(input)
    return discoveryOutcome
  },
}))

mock.module("#lib/server/mcp-discovery-inventory.ts", () => ({
  readMcpDiscoveryRecord: async (tenantId: string, serverId: string) => {
    recordReads.push({ tenantId, serverId })
    return discoveryRecord
  },
}))

const { POST, GET } = await import("./+server")

function baseOutcome(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    status: "synced",
    catalogueVersion: 3,
    catalogueHash: "a".repeat(64),
    added: ["create_issue"],
    removed: [],
    notObserved: [],
    definitionDrift: [],
    descriptionDrift: [],
    rejected: [],
    flaggedDescriptions: [],
    unchanged: 0,
    truncated: false,
    observedByUserId: null,
    discoveryCredentialMode: "tenant_shared",
    authorizationServer: { issuer: "https://mcp.acme.example", discoverySource: "oauth_authorization_server" },
    error: null,
    ...overrides,
  }
}

function makeRequest(body: unknown, options?: { csrf?: boolean; method?: string }): Request {
  const headers: Record<string, string> = { "Content-Type": "application/json" }
  if (options?.csrf !== false) headers["x-csrf-token"] = CSRF_TOKEN
  return new Request(`https://console.example/api/v1/mcp-servers/${SERVER_ID}/discovery`, {
    method: options?.method ?? "POST",
    headers,
    ...(options?.method === "GET" ? {} : { body: JSON.stringify(body) }),
  })
}

async function post(body: unknown, options?: { csrf?: boolean; id?: string }): Promise<Response> {
  return POST({ request: makeRequest(body, options), params: { id: options?.id ?? SERVER_ID } } as never)
}

async function get(id: string = SERVER_ID): Promise<Response> {
  return GET({ request: makeRequest(null, { method: "GET" }), params: { id } } as never)
}

beforeEach(() => {
  authResult = {
    tenantId: TENANT,
    userId: "idp-user-1",
    email: "admin@example.com",
    roles: ["admins"],
    session: { csrfToken: CSRF_TOKEN },
  }
  csrfFailure = null
  discoveryOutcome = baseOutcome()
  discoveryRecord = { mcpServerId: SERVER_ID, discoveryStatus: "synced", toolCount: 1 }
  auditCalls.length = 0
  discoveryCalls.length = 0
  recordReads.length = 0
})

describe("POST /api/v1/mcp-servers/[id]/discovery", () => {
  test("401 when unauthenticated", async () => {
    authResult = new ApiError(401, "Missing or invalid authentication")
    const res = await post({})
    expect(res.status).toBe(401)
    expect(discoveryCalls).toEqual([])
  })

  test("403 when the caller is not an admin", async () => {
    authResult = new ApiError(403, "Insufficient permissions")
    const res = await post({})
    expect(res.status).toBe(403)
    expect(discoveryCalls).toEqual([])
  })

  test("403 when the CSRF token is missing", async () => {
    csrfFailure = new ApiError(403, "CSRF validation failed")
    const res = await post({}, { csrf: false })
    expect(res.status).toBe(403)
    expect(discoveryCalls).toEqual([])
  })

  test("400 when the server id is not a UUID", async () => {
    const res = await post({}, { id: "../../etc/passwd" })
    expect(res.status).toBe(400)
    expect(discoveryCalls).toEqual([])
  })

  test("400 on an unknown body field", async () => {
    const res = await post({ observerAccessToken: "x", pleaseDisableChecks: true })
    expect(res.status).toBe(400)
  })

  test("400 when the observer credential contains a header-injection newline", async () => {
    const res = await post({ observerAccessToken: "Bearer abc\r\nX-Evil: 1" })
    expect(res.status).toBe(400)
    expect(discoveryCalls).toEqual([])
  })

  test("400 when the observer credential is the masked sentinel", async () => {
    const res = await post({ observerAccessToken: "••••••" })
    expect(res.status).toBe(400)
  })

  test("runs discovery scoped to the caller tenant and the path server id", async () => {
    const res = await post({})
    expect(res.status).toBe(200)
    expect(discoveryCalls[0]?.tenantId).toBe(TENANT)
    expect(discoveryCalls[0]?.serverId).toBe(SERVER_ID)
    expect((discoveryCalls[0]?.actor as Record<string, unknown>).isInteractive).toBe(true)
  })

  test("a foreign-tenant caller reaches only its own tenant scope", async () => {
    authResult = { ...(authResult as AuthDouble), tenantId: FOREIGN_TENANT }
    discoveryOutcome = baseOutcome({ status: "error", error: { code: "not_found", message: "MCP server not found" } })
    const res = await post({})
    expect(res.status).toBe(404)
    expect(discoveryCalls[0]?.tenantId).toBe(FOREIGN_TENANT)
  })

  test("cannot be steered at another server by the body", async () => {
    const res = await post({ serverId: OTHER_SERVER_ID })
    expect(res.status).toBe(400)
    expect(discoveryCalls).toEqual([])
  })

  test("passes an explicit observer credential through but never audits it", async () => {
    discoveryOutcome = baseOutcome({ discoveryCredentialMode: "per_user_observed", observedByUserId: "u-1" })
    const res = await post({ observerAccessToken: OBSERVER_TOKEN })
    expect(res.status).toBe(200)
    expect(discoveryCalls[0]?.observerAccessToken).toBe(OBSERVER_TOKEN)
    expect(JSON.stringify(auditCalls)).not.toContain("observer-secret-value")
    expect(await res.text()).not.toContain("observer-secret-value")
  })

  test("409 when a per-user server has no discovery credential", async () => {
    discoveryOutcome = baseOutcome({
      status: "awaiting_credential",
      error: { code: "awaiting_credential", message: "Discovery needs a credential" },
    })
    const res = await post({})
    expect(res.status).toBe(409)
    expect((await res.json()).error.code).toBe("awaiting_credential")
  })

  test("409 when the observer cannot be attributed", async () => {
    discoveryOutcome = baseOutcome({
      status: "awaiting_credential",
      error: { code: "observer_unresolved", message: "Observer cannot be attributed" },
    })
    expect((await post({ observerAccessToken: OBSERVER_TOKEN })).status).toBe(409)
  })

  test("422 when the server is not a discoverable remote endpoint", async () => {
    discoveryOutcome = baseOutcome({ status: "error", error: { code: "not_remote", message: "Not remote" } })
    expect((await post({})).status).toBe(422)
  })

  test("400 when the endpoint is a blocked outbound target", async () => {
    discoveryOutcome = baseOutcome({ status: "error", error: { code: "blocked_target", message: "Blocked" } })
    expect((await post({})).status).toBe(400)
  })

  test("502 when the endpoint is unreachable", async () => {
    discoveryOutcome = baseOutcome({ status: "error", error: { code: "unreachable", message: "Unreachable" } })
    expect((await post({})).status).toBe(502)
  })

  test("502 on a protocol error", async () => {
    discoveryOutcome = baseOutcome({ status: "error", error: { code: "protocol_error", message: "Bad JSON-RPC" } })
    expect((await post({})).status).toBe(502)
  })

  test("audits every attempt with the outcome status", async () => {
    await post({})
    expect(auditCalls[0]?.status).toBe(200)
    expect(auditCalls[0]?.details?.discoveryStatus).toBe("synced")
    expect(auditCalls[0]?.details?.change).toEqual(expect.objectContaining({ v: 1, masked: [] }))
  })

  test("responses are not cacheable", async () => {
    const res = await post({})
    expect(res.headers.get("Cache-Control")).toBe("no-store")
  })
})

describe("GET /api/v1/mcp-servers/[id]/discovery", () => {
  test("401 when unauthenticated", async () => {
    authResult = new ApiError(401, "Missing or invalid authentication")
    expect((await get()).status).toBe(401)
  })

  test("scopes the read to the caller tenant", async () => {
    const res = await get()
    expect(res.status).toBe(200)
    expect(recordReads[0]).toEqual({ tenantId: TENANT, serverId: SERVER_ID })
  })

  test("404 when the server has never been discovered", async () => {
    discoveryRecord = null
    expect((await get()).status).toBe(404)
  })

  test("400 when the id is not a UUID", async () => {
    expect((await get("not-a-uuid")).status).toBe(400)
    expect(recordReads).toEqual([])
  })

  test("responses are not cacheable", async () => {
    expect((await get()).headers.get("Cache-Control")).toBe("no-store")
  })
})
