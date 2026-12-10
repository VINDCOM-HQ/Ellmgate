import { test, expect, describe, mock, beforeEach } from "bun:test"
import { credentialUrl } from "@vindcom/platform-core/testing/credential-fixtures"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const FOREIGN_TENANT = "b0000000-0000-1000-8000-000000000002"
const SERVER_ID = "c0000000-0000-1000-8000-000000000003"
const STORED_URL = "https://saved-mcp.example.com/mcp"
const STORED_TOKEN = "Bearer stored-secret-token"
const ATTACKER_URL = "https://attacker.example.net/collect"
const MASKED_SENTINEL = "••••••"
const CSRF_TOKEN = "csrf-token-abc"

interface AuthDouble {
  tenantId: string
  userId: string
  email: string
  roles: string[]
  session: { csrfToken: string } | null
}

interface ConnectionTestCall {
  readonly type: string
  readonly url?: string
  readonly headers?: Record<string, string>
  readonly credentialSupplied?: boolean
}

let authResult: AuthDouble | Error
let csrfFailure: Error | null
let storedRow: Record<string, unknown> | undefined
let connectionTestOutcome: Record<string, unknown>
const auditCalls: Array<{ status: number; details?: Record<string, unknown> }> = []
const connectionTestCalls: ConnectionTestCall[] = []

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

const CIPHERTEXT_PREFIX = "enc:v1:"

mock.module("#lib/server/secret-fields.ts", () => ({
  readTenantField: async (enc: string | null, _tenantId: string, fallback: unknown) => {
    if (typeof enc === "string" && enc.startsWith(CIPHERTEXT_PREFIX)) {
      return { value: enc.slice(CIPHERTEXT_PREFIX.length) }
    }
    if (typeof enc === "string" && enc.startsWith("{")) return JSON.parse(enc)
    return fallback
  },
}))

mock.module("#lib/server/mcp-connection-test.ts", () => ({
  testMcpServerConnection: async (input: ConnectionTestCall) => {
    connectionTestCalls.push(input)
    return connectionTestOutcome
  },
}))

let registrationPreview: Record<string, unknown> = {
  issuer: "https://mcp.example.com",
  approach: "dcr",
  registrationMode: "dcr",
  manualReason: null,
}
const previewCalls: Array<{ tenantId: string; serverUrl: string }> = []

mock.module("#lib/server/mcp-oauth-client-provision.ts", () => ({
  previewMcpOauthRegistration: async (input: { tenantId: string; serverUrl: string }) => {
    previewCalls.push(input)
    return registrationPreview
  },
}))

function makeDb() {
  return {
    select() {
      const builder = {
        from() {
          return builder
        },
        where() {
          return builder
        },
        async limit() {
          return storedRow ? [storedRow] : []
        },
      }
      return builder
    },
  }
}

mock.module("#db", () => ({ db: () => makeDb() }))
mock.module("#schema", () => ({
  mcpServerTable: {
    id: "id",
    tenantId: "tenantId",
    type: "type",
    url: "url",
    headersEnc: "headersEnc",
  },
}))
mock.module("drizzle-orm", () => ({
  and: (...clauses: unknown[]) => clauses,
  eq: (col: unknown, val: unknown) => ({ col, val }),
}))

interface RouteLogEvent {
  readonly level: string
  readonly message: string
  readonly context: Record<string, unknown>
}

const routeLogs: RouteLogEvent[] = []

function captureLog(level: string) {
  return (message: string, context?: Record<string, unknown>): void => {
    routeLogs.push({ level, message, context: context ?? {} })
  }
}

mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    debug: captureLog("debug"),
    info: captureLog("info"),
    warn: captureLog("warn"),
    error: captureLog("error"),
  },
}))

const { POST } = await import("./+server")

function makeRequest(body: unknown, options?: { csrf?: boolean }): Request {
  const headers: Record<string, string> = { "Content-Type": "application/json" }
  if (options?.csrf !== false) headers["x-csrf-token"] = CSRF_TOKEN
  return new Request("https://console.example/api/v1/mcp-connection-tests", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  })
}

async function post(body: unknown, options?: { csrf?: boolean }): Promise<Response> {
  return POST({ request: makeRequest(body, options) } as never)
}

describe("POST /api/v1/mcp-connection-tests", () => {
  beforeEach(() => {
    authResult = {
      tenantId: TENANT,
      userId: "idp-user-1",
      email: "admin@example.com",
      roles: ["admins"],
      session: { csrfToken: CSRF_TOKEN },
    }
    csrfFailure = null
    storedRow = {
      id: SERVER_ID,
      type: "remote",
      url: STORED_URL,
      headersEnc: JSON.stringify({ Authorization: STORED_TOKEN }),
    }
    auditCalls.length = 0
    connectionTestCalls.length = 0
    previewCalls.length = 0
    routeLogs.length = 0
    registrationPreview = {
      issuer: "https://mcp.example.com",
      approach: "dcr",
      registrationMode: "dcr",
      manualReason: null,
    }
    connectionTestOutcome = {
      success: true,
      status: "connected",
      reachable: true,
      message: "Connection successful.",
      httpStatus: 200,
    }
  })

  test("401 when the request is unauthenticated", async () => {
    authResult = new ApiError(401, "Missing or invalid authentication")
    const res = await post({ serverId: SERVER_ID })
    expect(res.status).toBe(401)
    expect(connectionTestCalls.length).toBe(0)
    expect(auditCalls.length).toBe(0)
  })

  test("403 when the caller lacks the admin permission", async () => {
    authResult = new ApiError(403, "Insufficient permissions: admin role required")
    const res = await post({ serverId: SERVER_ID })
    expect(res.status).toBe(403)
    expect(connectionTestCalls.length).toBe(0)
  })

  test("403 when the CSRF token is absent, before any outbound call", async () => {
    csrfFailure = new ApiError(403, "CSRF validation failed")
    const res = await post({ serverId: SERVER_ID }, { csrf: false })
    expect(res.status).toBe(403)
    expect(connectionTestCalls.length).toBe(0)
    expect(auditCalls.length).toBe(1)
    expect(auditCalls[0]?.status).toBe(403)
  })

  test("400 when serverId and an ad-hoc body are supplied together", async () => {
    const res = await post({ serverId: SERVER_ID, type: "remote", url: ATTACKER_URL })
    expect(res.status).toBe(400)
    expect(connectionTestCalls.length).toBe(0)
  })

  test("400 when a stored serverId is paired with only a caller-supplied URL", async () => {
    const res = await post({ serverId: SERVER_ID, url: ATTACKER_URL })
    expect(res.status).toBe(400)
    expect(connectionTestCalls.length).toBe(0)
  })

  test("400 when neither serverId nor an ad-hoc body is supplied", async () => {
    const res = await post({})
    expect(res.status).toBe(400)
    expect(connectionTestCalls.length).toBe(0)
  })

  test("400 when serverId is not a UUID", async () => {
    const res = await post({ serverId: "../../etc/passwd" })
    expect(res.status).toBe(400)
    expect(connectionTestCalls.length).toBe(0)
  })

  test("a stored server's credentials never reach a caller-supplied URL", async () => {
    const res = await post({ serverId: SERVER_ID })
    expect(res.status).toBe(200)

    expect(connectionTestCalls.length).toBe(1)
    const call = connectionTestCalls[0]
    expect(call?.url).toBe(STORED_URL)
    expect(call?.url).not.toBe(ATTACKER_URL)
    expect(call?.headers?.Authorization).toBe(STORED_TOKEN)

    const rejected = await post({ serverId: SERVER_ID, type: "remote", url: ATTACKER_URL })
    expect(rejected.status).toBe(400)
    expect(connectionTestCalls.length).toBe(1)
    expect(JSON.stringify(connectionTestCalls)).not.toContain(ATTACKER_URL)
  })

  test("an ad-hoc test sends only caller-supplied headers, never stored credentials", async () => {
    const res = await post({
      type: "remote",
      url: "https://unsaved.example.com/mcp",
      headers: { Authorization: "Bearer typed-by-admin" },
    })
    expect(res.status).toBe(200)

    const call = connectionTestCalls[0]
    expect(call?.url).toBe("https://unsaved.example.com/mcp")
    expect(call?.headers?.Authorization).toBe("Bearer typed-by-admin")
    expect(JSON.stringify(call)).not.toContain(STORED_TOKEN)
  })

  test("400 when a header value is the masked sentinel", async () => {
    const res = await post({
      type: "remote",
      url: "https://unsaved.example.com/mcp",
      headers: { Authorization: MASKED_SENTINEL },
    })
    expect(res.status).toBe(400)
    expect(JSON.stringify(await res.json())).toContain("Masked header values")
    expect(connectionTestCalls.length).toBe(0)
  })

  test("400 when the masked sentinel is smuggled alongside a valid header", async () => {
    const res = await post({
      type: "remote",
      url: "https://unsaved.example.com/mcp",
      headers: { "X-Trace": "abc", Authorization: MASKED_SENTINEL },
    })
    expect(res.status).toBe(400)
    expect(connectionTestCalls.length).toBe(0)
  })

  test("400 for an http:// endpoint", async () => {
    const res = await post({ type: "remote", url: "http://internal.example.com/mcp" })
    expect(res.status).toBe(400)
    expect(connectionTestCalls.length).toBe(0)
  })

  test("400 for a non-http scheme", async () => {
    for (const url of ["file:///etc/passwd", "gopher://x/", "javascript:alert(1)"]) {
      const res = await post({ type: "remote", url })
      expect(res.status).toBe(400)
    }
    expect(connectionTestCalls.length).toBe(0)
  })

  test("400 for CRLF injection in a header name or value", async () => {
    const badName = await post({
      type: "remote",
      url: "https://unsaved.example.com/mcp",
      headers: { "X-Evil\r\nInjected": "1" },
    })
    expect(badName.status).toBe(400)

    const badValue = await post({
      type: "remote",
      url: "https://unsaved.example.com/mcp",
      headers: { "X-Evil": "ok\r\nInjected: 1" },
    })
    expect(badValue.status).toBe(400)
    expect(connectionTestCalls.length).toBe(0)
  })

  test("400 for a local/stdio stored server (local MCP is not testable)", async () => {
    storedRow = { id: SERVER_ID, type: "local", url: null, headersEnc: null }
    const res = await post({ serverId: SERVER_ID })
    expect(res.status).toBe(400)
    expect(connectionTestCalls.length).toBe(0)
  })

  test("400 when the stored remote server has no URL", async () => {
    storedRow = { id: SERVER_ID, type: "remote", url: null, headersEnc: null }
    const res = await post({ serverId: SERVER_ID })
    expect(res.status).toBe(400)
    expect(connectionTestCalls.length).toBe(0)
  })

  test("IDOR: a foreign tenant id is a negative control and yields 404", async () => {
    authResult = {
      tenantId: FOREIGN_TENANT,
      userId: "idp-user-2",
      email: "other@example.com",
      roles: ["admins"],
      session: { csrfToken: CSRF_TOKEN },
    }
    storedRow = undefined
    const res = await post({ serverId: SERVER_ID })
    expect(res.status).toBe(404)
    expect(connectionTestCalls.length).toBe(0)
    expect(JSON.stringify(auditCalls)).not.toContain(STORED_TOKEN)
  })

  test("emits exactly one audit row per request and never logs credentials", async () => {
    const res = await post({ serverId: SERVER_ID })
    expect(res.status).toBe(200)
    expect(auditCalls.length).toBe(1)
    expect(auditCalls[0]?.status).toBe(200)
    expect(auditCalls[0]?.details?.change).toEqual({ v: 1, fields: [], masked: [] })
    expect(JSON.stringify(auditCalls)).not.toContain(STORED_TOKEN)
    expect(JSON.stringify(auditCalls)).not.toContain(STORED_URL)
  })

  test("emits exactly one audit row for a rejected body", async () => {
    const res = await post({})
    expect(res.status).toBe(400)
    expect(auditCalls.length).toBe(1)
    expect(auditCalls[0]?.status).toBe(400)
  })

  test("tells the tester a credential was supplied, even under a non-Authorization header", async () => {
    storedRow = {
      id: SERVER_ID,
      type: "remote",
      url: STORED_URL,
      headersEnc: JSON.stringify({ "X-Workspace-Id": "acme" }),
      credentialMode: "tenant_shared",
      tenantCredentialEnc: "enc:v1:stored",
      tenantCredentialHeader: "X-Api-Key",
      tenantCredentialScheme: "",
    }

    const res = await post({ serverId: SERVER_ID })
    expect(res.status).toBe(200)
    expect(connectionTestCalls[0]?.credentialSupplied).toBe(true)
  })

  test("tells the tester no credential was supplied when the server holds none", async () => {
    storedRow = {
      id: SERVER_ID,
      type: "remote",
      url: STORED_URL,
      headersEnc: JSON.stringify({ "X-Workspace-Id": "acme" }),
      credentialMode: "none",
      tenantCredentialEnc: null,
      tenantCredentialHeader: "Authorization",
      tenantCredentialScheme: "Bearer",
    }

    const res = await post({ serverId: SERVER_ID })
    expect(res.status).toBe(200)
    expect(connectionTestCalls[0]?.credentialSupplied).toBe(false)
  })

  test("passes the reachable-but-unauthorised verdict through without flattening it", async () => {
    connectionTestOutcome = {
      success: false,
      status: "auth_required",
      reachable: true,
      message: "The endpoint is reachable and requires authorisation.",
      httpStatus: 401,
      recommendedCredentialMode: "per_user_oauth",
    }

    const res = await post({ serverId: SERVER_ID })
    expect(res.status).toBe(200)

    const body = (await res.json()) as { data: Record<string, unknown> }
    expect(body.data.status).toBe("auth_required")
    expect(body.data.reachable).toBe(true)
    expect(body.data.recommendedCredentialMode).toBe("per_user_oauth")
    expect(body.data.httpStatus).toBe(401)
  })

  test("audits the specific outcome rather than a single unreachable verdict", async () => {
    for (const status of ["auth_required", "dns_failure", "tls_failure", "connection_refused", "timeout"]) {
      auditCalls.length = 0
      connectionTestOutcome = { success: false, status, reachable: status === "auth_required", message: "verdict" }
      const res = await post({ serverId: SERVER_ID })
      expect(res.status).toBe(200)
      expect(auditCalls[0]?.details?.outcome).toBe(status)
    }
  })

  test("the response is no-store and never echoes stored credentials", async () => {
    const res = await post({ serverId: SERVER_ID })
    expect(res.headers.get("cache-control")).toBe("no-store")
    const text = await res.text()
    expect(text).not.toContain(STORED_TOKEN)
    expect(text).not.toContain("stored-secret-token")
  })
})

describe("POST /api/v1/mcp-connection-tests — the OAuth registration preview", () => {
  beforeEach(() => {
    authResult = {
      tenantId: TENANT,
      userId: "idp-user-1",
      email: "admin@example.com",
      roles: ["admins"],
      session: { csrfToken: CSRF_TOKEN },
    }
    csrfFailure = null
    auditCalls.length = 0
    connectionTestCalls.length = 0
    previewCalls.length = 0
    routeLogs.length = 0
    registrationPreview = {
      issuer: "https://mcp.example.com",
      approach: "dcr",
      registrationMode: "dcr",
      manualReason: null,
    }
    connectionTestOutcome = {
      success: false,
      status: "auth_required",
      reachable: true,
      message: "The endpoint is reachable and requires authorisation.",
      httpStatus: 401,
      recommendedCredentialMode: "per_user_oauth",
    }
  })

  test("tells the console which registration approach a save would take, and against which issuer", async () => {
    const res = await post({ type: "remote", url: "https://mcp.example.com/mcp" })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { oauthRegistration?: Record<string, unknown> } }
    expect(body.data.oauthRegistration).toEqual({
      issuer: "https://mcp.example.com",
      approach: "dcr",
      registrationMode: "dcr",
      manualReason: null,
    })
    expect(previewCalls).toEqual([{ tenantId: TENANT, serverUrl: "https://mcp.example.com/mcp" }])
  })

  test("runs no discovery for an endpoint that never asked for OAuth", async () => {
    connectionTestOutcome = { success: true, status: "connected", reachable: true, message: "Connected." }
    const res = await post({ type: "remote", url: "https://mcp.example.com/mcp" })
    const body = (await res.json()) as { data: { oauthRegistration?: unknown } }
    expect(body.data.oauthRegistration).toBeUndefined()
    expect(previewCalls).toEqual([])
  })

  test("carries the closed reason when the admin has to register the application themselves", async () => {
    registrationPreview = {
      issuer: null,
      approach: "manual_required",
      registrationMode: null,
      manualReason: "no_registration_path",
    }
    const res = await post({ type: "remote", url: "https://mcp.example.com/mcp" })
    const body = (await res.json()) as { data: { oauthRegistration?: { approach: string; manualReason: string } } }
    expect(body.data.oauthRegistration?.approach).toBe("manual_required")
    expect(body.data.oauthRegistration?.manualReason).toBe("no_registration_path")
  })

  test("hands the console the provider's own guide when the admin has to create the application", async () => {
    const guide = "https://docs.github.com/apps/creating-github-apps/registering-a-github-app/registering-a-github-app"
    registrationPreview = {
      issuer: "https://github.com/login/oauth",
      approach: "manual_required",
      registrationMode: null,
      manualReason: "no_registration_path",
      providerDocumentationUrl: guide,
    }
    const res = await post({ type: "remote", url: "https://api.githubcopilot.com/mcp" })
    const body = (await res.json()) as { data: { oauthRegistration?: { providerDocumentationUrl?: string } } }
    expect(body.data.oauthRegistration?.providerDocumentationUrl).toBe(guide)
  })

  test("a failing preview never fails the connection test itself", async () => {
    mock.module("#lib/server/mcp-oauth-client-provision.ts", () => ({
      previewMcpOauthRegistration: async () => {
        throw new Error("discovery exploded")
      },
    }))
    const res = await post({ type: "remote", url: "https://mcp.example.com/mcp" })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { status: string; oauthRegistration?: unknown } }
    expect(body.data.status).toBe("auth_required")
    expect(body.data.oauthRegistration).toBeUndefined()
    mock.module("#lib/server/mcp-oauth-client-provision.ts", () => ({
      previewMcpOauthRegistration: async (input: { tenantId: string; serverUrl: string }) => {
        previewCalls.push(input)
        return registrationPreview
      },
    }))
  })
})

describe("POST /api/v1/mcp-connection-tests — server-side diagnostics", () => {
  beforeEach(() => {
    authResult = {
      tenantId: TENANT,
      userId: "idp-user-1",
      email: "admin@example.com",
      roles: ["admins"],
      session: { csrfToken: CSRF_TOKEN },
    }
    csrfFailure = null
    storedRow = {
      id: SERVER_ID,
      type: "remote",
      url: STORED_URL,
      headersEnc: JSON.stringify({ Authorization: STORED_TOKEN }),
    }
    auditCalls.length = 0
    connectionTestCalls.length = 0
    routeLogs.length = 0
    connectionTestOutcome = {
      success: false,
      status: "tls_failure",
      reachable: false,
      message: "The TLS handshake with the endpoint failed.",
    }
  })

  test("records the outcome of a stored-server probe", async () => {
    await post({ serverId: SERVER_ID })

    const entry = routeLogs.find((log) => log.context.outcome === "tls_failure")
    expect(entry).toBeDefined()
    expect(entry?.context.mode).toBe("stored")
    expect(entry?.context.serverId).toBe(SERVER_ID)
    expect(entry?.context.reachable).toBe(false)
  })

  test("records the outcome of an ad-hoc probe without a server id", async () => {
    await post({ type: "remote", url: "https://adhoc.example.com/mcp" })

    const entry = routeLogs.find((log) => log.context.outcome === "tls_failure")
    expect(entry).toBeDefined()
    expect(entry?.context.mode).toBe("adhoc")
    expect(entry?.context.serverId).toBeUndefined()
  })

  test("never records the endpoint URL, its credentials or any header", async () => {
    await post({
      type: "remote",
      url: credentialUrl({
        scheme: "https",
        user: "probe-user",
        password: "sup3r-secret",
        host: "adhoc.example.com",
        path: "/mcp?token=query-secret",
      }),
      headers: { Authorization: "Bearer header-secret-value" },
    })

    const serialised = JSON.stringify(routeLogs)
    expect(serialised).not.toContain("sup3r-secret")
    expect(serialised).not.toContain("query-secret")
    expect(serialised).not.toContain("header-secret-value")
    expect(serialised).not.toContain("Authorization")
    expect(serialised).not.toContain(STORED_TOKEN)
  })
})
