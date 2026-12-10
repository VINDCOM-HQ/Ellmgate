import { test, expect, describe, mock, beforeEach } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const FOREIGN_TENANT = "b0000000-0000-1000-8000-000000000002"
const CLIENT_ID = "c0000000-0000-1000-8000-000000000010"
const OTHER_CLIENT_ID = "c0000000-0000-1000-8000-000000000011"
const CSRF_TOKEN = "csrf"
const REGISTRATION_ACCESS_TOKEN = "rat-do-not-log-me"
const REGISTRATION_TOKEN_CIPHERTEXT = "enc:v1:rat-ciphertext"
const MANAGEMENT_URI = "https://mcp.atlassian.com/v1/register/issued-client"

type Row = Record<string, unknown>

interface AuthDouble {
  tenantId: string
  userId: string
  email: string
  roles: string[]
  session: { csrfToken: string } | null
}

let authResult: AuthDouble | Error
let csrfFailure: Error | null
let oauthClientRows: Row[] = []
let serverRows: Row[] = []
let deletes: Array<{ clause: unknown }> = []
let deregisterCalls: Array<Record<string, unknown>> = []
let deregisterResult: Record<string, unknown> = { status: "deregistered" }
let sequence: string[] = []
const auditCalls: Array<{ status: number; details?: Record<string, unknown> }> = []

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

mock.module("#lib/server/mcp-oauth-client.ts", () => ({
  summariseMcpOauthClient: (row: Row) => ({
    id: row.id,
    label: row.label,
    issuer: row.issuer,
    registrationMode: row.registrationMode,
    enabled: row.enabled !== false,
    usable: true,
    registered: true,
  }),
  openMcpOauthRegistrationAccessToken: async (ciphertext: string | null) =>
    ciphertext === REGISTRATION_TOKEN_CIPHERTEXT ? REGISTRATION_ACCESS_TOKEN : null,
}))

mock.module("#lib/server/mcp-oauth-dynamic-registration.ts", () => ({
  deregisterMcpDynamicClient: async (input: Record<string, unknown>) => {
    sequence.push("deregister")
    deregisterCalls.push(input)
    return deregisterResult
  },
}))

mock.module("#db", () => ({
  db: () => ({
    select(columns?: Record<string, string>) {
      let source: Row[] = []
      const builder = {
        from(table: { __name?: string }) {
          source = table.__name === "mcp_server" ? serverRows : oauthClientRows
          return builder
        },
        where() {
          return builder
        },
        limit() {
          return builder
        },
        then(resolve: (rows: Row[]) => unknown) {
          return Promise.resolve(
            resolve(
              source.map((row) =>
                columns ? Object.fromEntries(Object.keys(columns).map((key) => [key, row[key]])) : { ...row },
              ),
            ),
          )
        },
      }
      return builder
    },
    delete() {
      return {
        where(clause: unknown) {
          return {
            returning: async () => {
              sequence.push("delete")
              deletes.push({ clause })
              return oauthClientRows.filter((row) => row.id === CLIENT_ID && row.tenantId === TENANT)
            },
          }
        },
      }
    },
  }),
}))

mock.module("#schema", () => ({
  mcpOauthClientTable: {
    __name: "mcp_oauth_client",
    id: "id",
    tenantId: "tenantId",
    label: "label",
    issuer: "issuer",
    registrationMode: "registrationMode",
    clientId: "clientId",
    cimdDocumentUrl: "cimdDocumentUrl",
    registrationAccessTokenEnc: "registrationAccessTokenEnc",
    registrationClientUri: "registrationClientUri",
    enabled: "enabled",
  },
  mcpServerTable: {
    __name: "mcp_server",
    id: "id",
    tenantId: "tenantId",
    name: "name",
    oauthClientId: "oauthClientId",
  },
}))

mock.module("drizzle-orm", () => ({
  and: (...clauses: unknown[]) => ({ and: clauses }),
  eq: (col: unknown, val: unknown) => ({ col, val }),
}))

const { DELETE, GET } = await import("./+server")

function clientRow(overrides: Row = {}): Row {
  return {
    id: CLIENT_ID,
    tenantId: TENANT,
    label: "Atlassian",
    issuer: "https://mcp.atlassian.com",
    registrationMode: "dcr",
    clientId: "issued-client",
    cimdDocumentUrl: null,
    registrationAccessTokenEnc: REGISTRATION_TOKEN_CIPHERTEXT,
    registrationClientUri: MANAGEMENT_URI,
    enabled: true,
    ...overrides,
  }
}

function serverRow(overrides: Row = {}): Row {
  return {
    id: "s0000000-0000-1000-8000-000000000020",
    tenantId: TENANT,
    name: "atlassian",
    oauthClientId: CLIENT_ID,
    ...overrides,
  }
}

async function del(id: string = CLIENT_ID, options?: { csrf?: boolean }): Promise<Response> {
  const headers: Record<string, string> = {}
  if (options?.csrf !== false) headers["x-csrf-token"] = CSRF_TOKEN
  const request = new Request(`https://console.example/api/v1/mcp-oauth-clients/${id}`, { method: "DELETE", headers })
  return DELETE({ request, params: { id } } as never)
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
  oauthClientRows = [clientRow()]
  serverRows = []
  deletes = []
  deregisterCalls = []
  deregisterResult = { status: "deregistered" }
  sequence = []
  auditCalls.length = 0
})

describe("DELETE /api/v1/mcp-oauth-clients/[id] — access control", () => {
  test("401 when the request is unauthenticated, and nothing is removed", async () => {
    authResult = new ApiError(401, "Missing or invalid authentication")
    expect((await del()).status).toBe(401)
    expect(deletes).toEqual([])
    expect(deregisterCalls).toEqual([])
  })

  test("403 when the caller is not an admin", async () => {
    authResult = new ApiError(403, "Insufficient permissions: admin role required")
    expect((await del()).status).toBe(403)
    expect(deletes).toEqual([])
    expect(deregisterCalls).toEqual([])
  })

  test("403 when the CSRF token is absent, before anything is removed or deregistered", async () => {
    csrfFailure = new ApiError(403, "CSRF validation failed")
    expect((await del(CLIENT_ID, { csrf: false })).status).toBe(403)
    expect(deletes).toEqual([])
    expect(deregisterCalls).toEqual([])
  })

  test("IDOR: another tenant's OAuth client is a 404, not a deletion", async () => {
    oauthClientRows = [clientRow({ tenantId: FOREIGN_TENANT })]
    const res = await del()
    expect(res.status).toBe(404)
    expect(deletes).toEqual([])
    expect(deregisterCalls).toEqual([])
  })

  test("IDOR: the 404 for a foreign client reveals nothing about it", async () => {
    oauthClientRows = [clientRow({ tenantId: FOREIGN_TENANT, label: "Someone else's app" })]
    const text = await (await del()).text()
    expect(text).not.toContain("Someone else's app")
    expect(text).not.toContain("mcp.atlassian.com")
    expect(text).not.toContain(FOREIGN_TENANT)
  })

  test("404 for an id this tenant has no row for", async () => {
    oauthClientRows = []
    expect((await del()).status).toBe(404)
    expect(deletes).toEqual([])
  })
})

describe("DELETE /api/v1/mcp-oauth-clients/[id] — input validation", () => {
  test("400 for an id that is not a UUID, before any lookup", async () => {
    for (const id of ["not-a-uuid", "../../etc/passwd", "1 OR 1=1", `${CLIENT_ID}\r\nX: y`, ""]) {
      deletes = []
      const res = await del(id)
      expect(res.status).toBe(400)
      expect(deletes).toEqual([])
      expect(deregisterCalls).toEqual([])
    }
  })
})

describe("DELETE /api/v1/mcp-oauth-clients/[id] — a linked server keeps its client", () => {
  test("409 when an MCP server still links this client, and nothing is deregistered", async () => {
    serverRows = [serverRow()]
    const res = await del()
    expect(res.status).toBe(409)
    const body = (await res.json()) as { error: string; code?: string }
    expect(body.error.code).toBe("mcp_oauth_client_in_use")
    expect(deletes).toEqual([])
    expect(deregisterCalls).toEqual([])
  })

  test("the refusal counts the holding servers in details without naming them, in a fixed message", async () => {
    serverRows = [serverRow(), serverRow({ id: "s2", name: "confluence" })]
    const body = (await (await del()).json()) as { error: { message: string; details: { holderCount: number } } }
    expect(body.error.details.holderCount).toBe(2)
    expect(body.error.message).not.toContain("2")
    expect(JSON.stringify(body)).not.toContain("confluence")
  })

  test("a server linked to a different client does not block the delete", async () => {
    serverRows = [serverRow({ oauthClientId: OTHER_CLIENT_ID })]
    expect((await del()).status).toBe(200)
  })

  test("another tenant's server is not treated as holding this client", async () => {
    serverRows = [serverRow({ tenantId: FOREIGN_TENANT })]
    expect((await del()).status).toBe(200)
  })
})

describe("DELETE /api/v1/mcp-oauth-clients/[id] — RFC 7592 deregistration, best effort", () => {
  test("deregisters upstream with the unsealed token before the row is removed", async () => {
    const res = await del()
    expect(res.status).toBe(200)
    expect(deregisterCalls).toEqual([
      { registrationClientUri: MANAGEMENT_URI, registrationAccessToken: REGISTRATION_ACCESS_TOKEN },
    ])
    expect(sequence).toEqual(["deregister", "delete"])
  })

  test("reports the reclaim in the response", async () => {
    const body = (await (await del()).json()) as { data: Record<string, unknown> }
    expect(body.data).toEqual({ upstreamDeregistration: "succeeded" })
  })

  test("an upstream refusal never blocks the local delete, and is reported", async () => {
    deregisterResult = { status: "failed", failure: "refused" }
    const res = await del()
    expect(res.status).toBe(200)
    expect(deletes).toHaveLength(1)
    const body = (await res.json()) as { data: Record<string, unknown> }
    expect(body.data).toEqual({
      upstreamDeregistration: "failed",
      upstreamDeregistrationFailure: "refused",
    })
  })

  test("a client with no stored registration access token is deleted with nothing attempted", async () => {
    for (const overrides of [
      { registrationAccessTokenEnc: null },
      { registrationClientUri: null },
      { registrationAccessTokenEnc: null, registrationClientUri: null },
      { registrationAccessTokenEnc: "enc:v1:unreadable" },
    ]) {
      deregisterCalls = []
      deletes = []
      oauthClientRows = [clientRow(overrides)]
      const res = await del()
      expect(res.status).toBe(200)
      expect(deregisterCalls).toEqual([])
      expect(deletes).toHaveLength(1)
      const body = (await res.json()) as { data: Record<string, unknown> }
      expect(body.data).toEqual({ upstreamDeregistration: "not_attempted" })
    }
  })

  test("a pre-registered client is removed without any upstream call at all", async () => {
    oauthClientRows = [
      clientRow({ registrationMode: "pre_registered", registrationAccessTokenEnc: null, registrationClientUri: null }),
    ]
    expect((await del()).status).toBe(200)
    expect(deregisterCalls).toEqual([])
  })
})

describe("DELETE /api/v1/mcp-oauth-clients/[id] — the token never leaks", () => {
  test("neither the registration access token nor its ciphertext appears in the response", async () => {
    const text = await (await del()).text()
    expect(text).not.toContain(REGISTRATION_ACCESS_TOKEN)
    expect(text).not.toContain(REGISTRATION_TOKEN_CIPHERTEXT)
    expect(text).not.toContain("registrationAccessToken")
  })

  test("the token appears nowhere in the audit trail either", async () => {
    await del()
    const serialised = JSON.stringify(auditCalls)
    expect(serialised).not.toContain(REGISTRATION_ACCESS_TOKEN)
    expect(serialised).not.toContain(REGISTRATION_TOKEN_CIPHERTEXT)
  })

  test("the token does not leak through the response of a failed deregistration either", async () => {
    deregisterResult = { status: "failed", failure: "refused" }
    const text = await (await del()).text()
    expect(text).not.toContain(REGISTRATION_ACCESS_TOKEN)
    expect(text).not.toContain(REGISTRATION_TOKEN_CIPHERTEXT)
  })
})

describe("DELETE /api/v1/mcp-oauth-clients/[id] — audit and caching", () => {
  test("audits the deletion with the reclaim outcome and the mode, never the client id", async () => {
    await del()
    const entry = auditCalls.find((call) => call.status === 200)
    expect(entry?.details).toMatchObject({
      operation: "mcp.oauth_client.delete",
      registrationMode: "dcr",
      upstreamDeregistration: "succeeded",
    })
    expect(JSON.stringify(entry?.details)).not.toContain("issued-client")
    const change = entry?.details?.change as { fields: string[]; masked: string[] } | undefined
    expect(change?.fields).toEqual(expect.arrayContaining(["label", "registrationAccessToken"]))
    expect(change?.masked).toContain("registrationAccessToken")
  })

  test("audits a failed reclaim so an orphan left behind is on the record", async () => {
    deregisterResult = { status: "failed", failure: "unreachable" }
    await del()
    const entry = auditCalls.find((call) => call.status === 200)
    expect(entry?.details).toMatchObject({
      upstreamDeregistration: "failed",
      upstreamDeregistrationFailure: "unreachable",
    })
  })

  test("the response is no-store", async () => {
    expect((await del()).headers.get("cache-control")).toBe("no-store")
  })

  test("the delete is scoped to both the id and the caller's tenant", async () => {
    await del()
    expect(JSON.stringify(deletes[0]?.clause)).toContain(TENANT)
    expect(JSON.stringify(deletes[0]?.clause)).toContain(CLIENT_ID)
  })
})

async function read(id: string = CLIENT_ID): Promise<Response> {
  const request = new Request(`https://console.example/api/v1/mcp-oauth-clients/${id}`, { method: "GET" })
  return GET({ request, params: { id } } as never)
}

describe("GET /api/v1/mcp-oauth-clients/[id]", () => {
  test("401 when the request is unauthenticated", async () => {
    authResult = new ApiError(401, "Missing or invalid authentication")
    expect((await read()).status).toBe(401)
  })

  test("403 when the caller is not an admin", async () => {
    authResult = new ApiError(403, "Insufficient permissions: admin role required")
    expect((await read()).status).toBe(403)
  })

  test("404 for another tenant's application (IDOR negative control)", async () => {
    oauthClientRows = [clientRow({ id: OTHER_CLIENT_ID, tenantId: FOREIGN_TENANT })]
    expect((await read(OTHER_CLIENT_ID)).status).toBe(404)
  })

  test("400 for an id that is not a UUID", async () => {
    expect((await read("not-a-uuid")).status).toBe(400)
  })

  test("200 with the same summary as the create, never the registration secrets", async () => {
    const response = await read()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const text = await response.text()
    expect(text).not.toContain(REGISTRATION_TOKEN_CIPHERTEXT)
    expect(text).not.toContain(MANAGEMENT_URI)
    const body = JSON.parse(text) as { data: Row }
    expect(body.data).toMatchObject({ id: CLIENT_ID, label: "Atlassian", registrationMode: "dcr" })
  })
})
