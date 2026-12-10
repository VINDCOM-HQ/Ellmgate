import { test, expect, describe, mock, beforeEach } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const FOREIGN_TENANT = "b0000000-0000-1000-8000-000000000002"
const CLIENT_SECRET_CIPHERTEXT = "enc:v1:never-leaves-the-server"
const CSRF_TOKEN = "csrf"
const GATEWAY_URL = "https://gateway.example.com"

interface AuthDouble {
  tenantId: string
  userId: string
  email: string
  roles: string[]
  session: { csrfToken: string } | null
}

let authResult: AuthDouble | Error
let csrfFailure: Error | null
let storedRows: Array<Record<string, unknown>> = []
let capturedWhere: unknown
const inserts: Array<Record<string, unknown>> = []
const auditCalls: Array<{ status: number; details?: Record<string, unknown> }> = []

mock.module("#runtime-env", () => ({ env: () => ({ GATEWAY_URL }) }))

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

mock.module("#lib/server/secret-fields.ts", () => ({
  encryptTenantField: async (value: unknown) => `enc:v1:${JSON.stringify(value)}`,
  readTenantField: async (enc: string | null) => (enc ? JSON.parse(enc) : null),
}))

mock.module("#lib/server/mcp-discovery-store.ts", () => ({
  resolveObserverUserId: async () => "user-row-1",
}))

mock.module("#db", () => ({
  db: () => ({
    select(columns: Record<string, string>) {
      const builder = {
        from() {
          return builder
        },
        where(clause: unknown) {
          capturedWhere = clause
          return builder
        },
        async orderBy() {
          return storedRows.map((row) => Object.fromEntries(Object.keys(columns).map((key) => [key, row[key]])))
        },
        then(resolve: (rows: Array<Record<string, unknown>>) => unknown) {
          return Promise.resolve(
            resolve(
              storedRows.map((row) =>
                columns ? Object.fromEntries(Object.keys(columns).map((key) => [key, row[key]])) : { ...row },
              ),
            ),
          )
        },
      }
      return builder
    },
    insert() {
      return {
        values(values: Record<string, unknown>) {
          inserts.push(values)
          return { returning: async () => [{ id: "created-client-1", ...values }] }
        },
      }
    },
  }),
}))

mock.module("#schema", () => ({
  mcpOauthClientTable: {
    id: "id",
    tenantId: "tenantId",
    label: "label",
    issuer: "issuer",
    registrationMode: "registrationMode",
    clientId: "clientId",
    cimdDocumentUrl: "cimdDocumentUrl",
    enabled: "enabled",
  },
  mcpServerTable: { id: "id", tenantId: "tenantId", name: "name", slug: "slug" },
  mcpClientRegistrationModes: ["pre_registered", "cimd", "dcr"],
  MCP_PROTOCOL_VERSION: "2025-11-25",
}))

mock.module("drizzle-orm", () => ({
  asc: (col: unknown) => ({ asc: col }),
  eq: (col: unknown, val: unknown) => ({ col, val }),
}))

const { GET, POST } = await import("./+server")

function makeRequest(): Request {
  return new Request("https://console.example/api/v1/mcp-oauth-clients", { method: "GET" })
}

async function get(): Promise<Response> {
  return GET({ request: makeRequest() } as never)
}

async function post(body: unknown, options?: { csrf?: boolean }): Promise<Response> {
  const headers: Record<string, string> = { "Content-Type": "application/json" }
  if (options?.csrf !== false) headers["x-csrf-token"] = CSRF_TOKEN
  const request = new Request("https://console.example/api/v1/mcp-oauth-clients", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  })
  return POST({ request } as never)
}

function usableRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "c0000000-0000-1000-8000-000000000010",
    tenantId: TENANT,
    label: "GitHub Copilot",
    issuer: "https://github.com/login/oauth",
    registrationMode: "pre_registered",
    clientId: "Iv1.abc123",
    clientSecretEnc: CLIENT_SECRET_CIPHERTEXT,
    cimdDocumentUrl: null,
    enabled: true,
    ...overrides,
  }
}

function preRegisteredBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    label: "Salesforce",
    issuer: "https://login.salesforce.com",
    registrationMode: "pre_registered",
    clientId: "3MVG9.abc",
    clientSecret: "super-secret-value",
    ...overrides,
  }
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
  storedRows = [usableRow()]
  capturedWhere = undefined
  inserts.length = 0
  auditCalls.length = 0
})

describe("GET /api/v1/mcp-oauth-clients", () => {
  test("401 when the request is unauthenticated", async () => {
    authResult = new ApiError(401, "Missing or invalid authentication")
    const res = await get()
    expect(res.status).toBe(401)
  })

  test("403 when the caller is not an admin", async () => {
    authResult = new ApiError(403, "Insufficient permissions: admin role required")
    const res = await get()
    expect(res.status).toBe(403)
  })

  test("lists the tenant's OAuth clients so per-user OAuth can be linked", async () => {
    const res = await get()
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: Array<Record<string, unknown>> }
    expect(body.data).toEqual([
      {
        id: "c0000000-0000-1000-8000-000000000010",
        label: "GitHub Copilot",
        issuer: "https://github.com/login/oauth",
        registrationMode: "pre_registered",
        enabled: true,
        usable: true,
        registered: true,
      },
    ])
  })

  test("shows a dcr client the console could not register yet as awaiting registration", async () => {
    storedRows = [usableRow({ registrationMode: "dcr", clientId: "" })]
    const body = (await (await get()).json()) as { data: Array<{ usable: boolean; registered: boolean }> }
    expect(body.data[0]).toMatchObject({ usable: true, registered: false })
  })

  test("shows a dcr client the console registered eagerly as registered", async () => {
    storedRows = [usableRow({ registrationMode: "dcr", clientId: "issued-client" })]
    const body = (await (await get()).json()) as { data: Array<{ registered: boolean }> }
    expect(body.data[0]?.registered).toBe(true)
  })

  test("scopes the query to the caller's tenant", async () => {
    await get()
    expect(capturedWhere).toEqual({ col: "tenantId", val: TENANT })
  })

  test("IDOR: a foreign tenant's row is dropped even if the query returns it", async () => {
    storedRows = [usableRow({ tenantId: FOREIGN_TENANT, label: "Someone else's app" })]
    const res = await get()
    const body = (await res.json()) as { data: unknown[] }
    expect(body.data).toEqual([])
  })

  test("never returns the client secret, its ciphertext, or the client id", async () => {
    const res = await get()
    const text = await res.text()
    expect(text).not.toContain(CLIENT_SECRET_CIPHERTEXT)
    expect(text).not.toContain("clientSecret")
    expect(text).not.toContain("Iv1.abc123")
  })

  test("never returns the registration access token, its ciphertext or the management URI", async () => {
    storedRows = [
      usableRow({
        registrationMode: "dcr",
        clientId: "issued-client",
        registrationAccessTokenEnc: "enc:v1:rat-ciphertext",
        registrationClientUri: "https://issuer.example/register/issued-client",
      }),
    ]
    const text = await (await get()).text()
    expect(text).not.toContain("enc:v1:rat-ciphertext")
    expect(text).not.toContain("registrationAccessToken")
    expect(text).not.toContain("issuer.example/register")
  })

  test("marks a disabled client as not usable rather than hiding it", async () => {
    storedRows = [usableRow({ enabled: false })]
    const res = await get()
    const body = (await res.json()) as { data: Array<{ enabled: boolean; usable: boolean }> }
    expect(body.data[0]).toMatchObject({ enabled: false, usable: false })
  })

  test("marks a pre-registered client with no pasted client id as not usable", async () => {
    storedRows = [usableRow({ clientId: "   " })]
    const res = await get()
    const body = (await res.json()) as { data: Array<{ usable: boolean }> }
    expect(body.data[0]?.usable).toBe(false)
  })

  test("marks a dcr client with no client id as usable, because the gateway registers it on first use", async () => {
    storedRows = [usableRow({ registrationMode: "dcr", clientId: "" })]
    const res = await get()
    const body = (await res.json()) as { data: Array<{ usable: boolean }> }
    expect(body.data[0]?.usable).toBe(true)
  })

  test("the response is no-store", async () => {
    const res = await get()
    expect(res.headers.get("cache-control")).toBe("no-store")
  })
})

describe("POST /api/v1/mcp-oauth-clients — access control", () => {
  test("401 when the request is unauthenticated, before anything is written", async () => {
    authResult = new ApiError(401, "Missing or invalid authentication")
    expect((await post(preRegisteredBody())).status).toBe(401)
    expect(inserts).toEqual([])
  })

  test("403 when the caller is not an admin", async () => {
    authResult = new ApiError(403, "Insufficient permissions: admin role required")
    expect((await post(preRegisteredBody())).status).toBe(403)
    expect(inserts).toEqual([])
  })

  test("403 when the CSRF token is absent, before anything is written", async () => {
    csrfFailure = new ApiError(403, "CSRF validation failed")
    expect((await post(preRegisteredBody(), { csrf: false })).status).toBe(403)
    expect(inserts).toEqual([])
  })

  test("IDOR: the row is written under the caller's tenant, never a supplied one", async () => {
    const res = await post(preRegisteredBody({ tenantId: FOREIGN_TENANT }))
    expect(res.status).toBe(400)
    expect(inserts).toEqual([])

    await post(preRegisteredBody())
    expect(inserts[0]?.tenantId).toBe(TENANT)
  })
})

describe("POST /api/v1/mcp-oauth-clients — the pasted application, the spec's step 1 and its last resort", () => {
  test("creates a pre-registered client and seals its secret", async () => {
    const res = await post(preRegisteredBody())
    expect(res.status).toBe(201)
    expect(inserts[0]).toMatchObject({
      tenantId: TENANT,
      label: "Salesforce",
      issuer: "https://login.salesforce.com",
      registrationMode: "pre_registered",
      clientId: "3MVG9.abc",
      tokenEndpointAuthMethod: "client_secret_post",
      cimdDocumentUrl: null,
    })
    expect(String(inserts[0]?.clientSecretEnc)).toStartWith("enc:v1:")
    expect(String(inserts[0]?.clientSecretEnc)).not.toBe("super-secret-value")
  })

  test("never returns the secret or its ciphertext in the response", async () => {
    const res = await post(preRegisteredBody())
    const text = await res.text()
    expect(text).not.toContain("super-secret-value")
    expect(text).not.toContain("enc:v1:")
    expect(text).not.toContain("3MVG9.abc")
  })

  test("the response is no-store", async () => {
    const res = await post(preRegisteredBody())
    expect(res.headers.get("cache-control")).toBe("no-store")
  })

  test("the audit trail records the creation without the client id or the secret", async () => {
    await post(preRegisteredBody())
    const entry = auditCalls.find((call) => call.status === 201)
    expect(entry?.details?.operation).toBe("mcp.oauth_client.create")
    expect(JSON.stringify(entry?.details)).not.toContain("super-secret-value")
    expect(JSON.stringify(entry?.details)).not.toContain("3MVG9.abc")
    const change = entry?.details?.change as { fields: string[]; masked: string[] } | undefined
    expect(change?.fields).toEqual(expect.arrayContaining(["label", "issuer", "clientId", "clientSecret"]))
    expect(change?.masked).toContain("clientSecret")
  })

  test("a public pre-registered client may skip the secret only by declaring no auth method", async () => {
    const withoutSecret = await post(preRegisteredBody({ clientSecret: undefined, tokenEndpointAuthMethod: undefined }))
    expect(withoutSecret.status).toBe(400)
    expect(inserts).toEqual([])

    const asPublicClient = await post(preRegisteredBody({ clientSecret: undefined, tokenEndpointAuthMethod: "none" }))
    expect(asPublicClient.status).toBe(201)
    expect(inserts[0]?.clientSecretEnc).toBeNull()
  })

  test("400 when a pre-registered client carries no client id", async () => {
    expect((await post(preRegisteredBody({ clientId: undefined }))).status).toBe(400)
    expect((await post(preRegisteredBody({ clientId: "   " }))).status).toBe(400)
    expect(inserts).toEqual([])
  })
})

describe("POST /api/v1/mcp-oauth-clients — dcr and cimd", () => {
  test("creates a dcr client that carries neither client id nor secret", async () => {
    const res = await post({ label: "Atlassian", issuer: "https://mcp.atlassian.com", registrationMode: "dcr" })
    expect(res.status).toBe(201)
    expect(inserts[0]).toMatchObject({
      registrationMode: "dcr",
      clientId: "",
      clientSecretEnc: null,
      tokenEndpointAuthMethod: "none",
      cimdDocumentUrl: null,
    })
  })

  test("a dcr client may not smuggle in a client id or a secret", async () => {
    for (const extra of [{ clientId: "abc" }, { clientSecret: "shh" }, { cimdDocumentUrl: "https://x.example/c" }]) {
      inserts.length = 0
      const res = await post({
        label: "Atlassian",
        issuer: "https://mcp.atlassian.com",
        registrationMode: "dcr",
        ...extra,
      })
      expect(res.status).toBe(400)
      expect(inserts).toEqual([])
    }
  })

  test("a cimd client's id is the metadata document URL exactly, as the spec requires", async () => {
    const res = await post({
      label: "Notion",
      issuer: "https://mcp.notion.com",
      registrationMode: "cimd",
      cimdDocumentUrl: "https://gateway.example.com/mcp/oauth/client",
    })
    expect(res.status).toBe(201)
    expect(inserts[0]).toMatchObject({
      registrationMode: "cimd",
      clientId: "https://gateway.example.com/mcp/oauth/client",
      cimdDocumentUrl: "https://gateway.example.com/mcp/oauth/client",
      tokenEndpointAuthMethod: "none",
      clientSecretEnc: null,
    })
  })

  test("a cimd document the upstream server could never fetch is refused", async () => {
    for (const cimdDocumentUrl of [
      "https://localhost/mcp/oauth/client",
      "https://127.0.0.1/mcp/oauth/client",
      "https://10.0.0.5/mcp/oauth/client",
      "http://gateway.example.com/mcp/oauth/client",
    ]) {
      inserts.length = 0
      const res = await post({
        label: "Notion",
        issuer: "https://mcp.notion.com",
        registrationMode: "cimd",
        cimdDocumentUrl,
      })
      expect(res.status).toBe(400)
      expect(inserts).toEqual([])
    }
  })

  test("400 for a cimd client with no document URL at all", async () => {
    const res = await post({ label: "Notion", issuer: "https://mcp.notion.com", registrationMode: "cimd" })
    expect(res.status).toBe(400)
    expect(inserts).toEqual([])
  })
})

describe("POST /api/v1/mcp-oauth-clients — input validation", () => {
  test("the redirect URI is the gateway's own callback and is never an admin input", async () => {
    const res = await post(preRegisteredBody({ redirectUri: "https://attacker.example/steal" }))
    expect(res.status).toBe(400)
    expect(inserts).toEqual([])

    await post(preRegisteredBody())
    expect(inserts[0]?.redirectUri).toBe("https://gateway.example.com/mcp/oauth/callback")
  })

  test("rejects a non-https issuer and an issuer that is not a URL", async () => {
    for (const issuer of ["http://login.salesforce.com", "login.salesforce.com", "javascript:alert(1)", ""]) {
      inserts.length = 0
      expect((await post(preRegisteredBody({ issuer }))).status).toBe(400)
      expect(inserts).toEqual([])
    }
  })

  test("rejects control characters, null bytes and CRLF in the label, issuer and client id", async () => {
    for (const body of [
      preRegisteredBody({ label: "line\r\nInjected: yes" }),
      preRegisteredBody({ label: "null\u0000byte" }),
      preRegisteredBody({ clientId: "abc\r\ndef" }),
      preRegisteredBody({ issuer: "https://ok.example/\u0000" }),
    ]) {
      inserts.length = 0
      expect((await post(body)).status).toBe(400)
      expect(inserts).toEqual([])
    }
  })

  test("rejects a registration mode the database would not accept", async () => {
    expect((await post(preRegisteredBody({ registrationMode: "manual_required" }))).status).toBe(400)
    expect(inserts).toEqual([])
  })

  test("rejects an unknown field rather than ignoring it", async () => {
    expect((await post(preRegisteredBody({ createdBy: "someone-else" }))).status).toBe(400)
    expect(inserts).toEqual([])
  })

  test("caps the scope list and each scope's length", async () => {
    expect((await post(preRegisteredBody({ defaultScopes: Array.from({ length: 200 }, () => "s") }))).status).toBe(400)
    expect((await post(preRegisteredBody({ defaultScopes: ["a".repeat(200)] }))).status).toBe(400)
    expect(inserts).toEqual([])
  })

  test("409 when the tenant already has an application with that label", async () => {
    storedRows = [usableRow({ label: "Salesforce" })]
    const res = await post(preRegisteredBody({ label: "Salesforce" }))
    expect(res.status).toBe(409)
    expect(inserts).toEqual([])
  })

  test("a foreign tenant's label is not treated as taken", async () => {
    storedRows = [usableRow({ tenantId: FOREIGN_TENANT, label: "Salesforce" })]
    const res = await post(preRegisteredBody({ label: "Salesforce" }))
    expect(res.status).toBe(201)
  })
})
