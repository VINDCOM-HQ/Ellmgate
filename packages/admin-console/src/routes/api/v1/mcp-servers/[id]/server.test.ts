import { beforeEach, describe, expect, mock, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { getTableName } from "drizzle-orm"
import { ApiError } from "#lib/server/api-utils.ts"
import {
  MCP_CREDENTIAL_MODES,
  MCP_IMPLEMENTED_CREDENTIAL_MODES,
  unimplementedMcpCredentialModes,
} from "@vindcom/platform-core/schemas/mcp-server"

const TENANT = "11110000-0000-4000-8000-000000000001"
const SERVER_ID = "11110000-0000-4000-8000-0000000000b1"
const FOREIGN_SERVER_ID = "22220000-0000-4000-8000-0000000000b2"
const OAUTH_CLIENT_ID = "11110000-0000-4000-8000-0000000000f1"
const FOREIGN_OAUTH_CLIENT_ID = "22220000-0000-4000-8000-0000000000f2"
const PROVISIONED_OAUTH_CLIENT_ID = "11110000-0000-4000-8000-0000000000f9"
const TENANT_IDP = "11110000-0000-4000-8000-00000000aaaa"
const CSRF_TOKEN = "csrf-token-abc"
const MASKED_SENTINEL = "••••••"

type Row = Record<string, unknown>

const fixtures = new Map<string, Row[]>()
const updates: Row[] = []
const deletes: string[] = []
const auditCalls: Array<{ status: number; details?: Record<string, unknown> }> = []
const provisionCalls: Array<{ serverUrl: string | null; label: string }> = []
const purgeCalls: Array<Record<string, unknown>> = []
let purgeResult: Record<string, unknown> | Error = {
  status: "purged",
  credentialsPurged: 2,
  principalsAffected: 2,
  upstreamRevocation: "succeeded",
  upstreamRevocationReason: null,
  upstreamTokensRevoked: 3,
  upstreamTokensFailed: 0,
}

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
    update(table: unknown) {
      const tableName = getTableName(table as never)
      return {
        set(values: Row) {
          updates.push(values)
          return {
            where: () => ({
              returning: async () => (fixtures.get(tableName) ?? []).map((row) => ({ ...row, ...values })),
            }),
          }
        },
      }
    },
    delete(table: unknown) {
      const tableName = getTableName(table as never)
      deletes.push(tableName)
      return { where: () => ({ returning: async () => fixtures.get(tableName) ?? [] }) }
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
  ConfigPublisher: { publishConfigChanged: () => undefined },
}))

mock.module("#lib/server/secret-fields.ts", () => ({
  encryptTenantField: async (value: unknown) => JSON.stringify(value),
  readTenantField: async (enc: string | null, _tenantId: string, fallback: unknown) =>
    enc ? JSON.parse(enc) : fallback,
}))

mock.module("#db", () => ({ db: () => makeDb() }))

mock.module("#lib/server/mcp-discovery-store.ts", () => ({
  resolveObserverUserId: async () => "user-row-1",
}))

const queueCalls: Array<Record<string, unknown>> = []
let queueFailure: Error | null = null

mock.module("#lib/server/mcp-discovery-queue.ts", () => ({
  queueMcpDiscoveryForSave: async (request: Record<string, unknown>) => {
    if (queueFailure) throw queueFailure
    queueCalls.push(request)
    return "connection_changed"
  },
}))

mock.module("#lib/server/mcp-credential-purge.ts", () => ({
  MCP_CREDENTIAL_PURGE_UNAVAILABLE_CODE: "mcp_credential_purge_unavailable",
  MCP_CREDENTIAL_PURGE_UNUSABLE_CODE: "mcp_credential_purge_unusable",
  purgeMcpServerCredentials: async (request: Record<string, unknown>) => {
    purgeCalls.push({ ...request })
    if (purgeResult instanceof Error) throw purgeResult
    return purgeResult
  },
}))

let provisionResult: { id: string; registration?: string; registrationFailure?: string } | Error = {
  id: PROVISIONED_OAUTH_CLIENT_ID,
}

function linkedOutcome(oauthClientId: string | null) {
  return { oauthClientId, registration: "not_required", registrationFailure: null }
}

mock.module("#lib/server/mcp-oauth-client-provision.ts", () => ({
  ensureOauthClientForPerUser: async (request: {
    credentialMode: string
    oauthClientId: string | null
    serverUrl: string | null
    label: string
    resolveCreatedBy: () => Promise<string | null>
  }) => {
    if (request.credentialMode !== "per_user_oauth") return linkedOutcome(request.oauthClientId)
    if (request.oauthClientId) return linkedOutcome(request.oauthClientId)
    provisionCalls.push({ serverUrl: request.serverUrl, label: request.label })
    if (provisionResult instanceof Error) throw provisionResult
    await request.resolveCreatedBy()
    return {
      oauthClientId: provisionResult.id,
      registration: provisionResult.registration ?? "registered",
      registrationFailure: provisionResult.registrationFailure ?? null,
    }
  },
  oauthRegistrationOf: (outcome: { registration: string; registrationFailure: string | null }) => ({
    status: outcome.registration,
    failure: outcome.registration === "deferred" ? outcome.registrationFailure : null,
  }),
}))

const { GET, PATCH, DELETE } = await import("./+server")

function makeRequest(method: string, body?: unknown, options?: { csrf?: boolean }): Request {
  const headers: Record<string, string> = { "Content-Type": "application/json" }
  if (options?.csrf !== false) headers["x-csrf-token"] = CSRF_TOKEN
  return new Request(`https://console.example/api/v1/mcp-servers/${SERVER_ID}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

async function put(body: unknown, options?: { csrf?: boolean; id?: string }): Promise<Response> {
  return PATCH({ request: makeRequest("PATCH", body, options), params: { id: options?.id ?? SERVER_ID } } as never)
}

function storedServer(overrides: Row = {}): Row {
  return {
    id: SERVER_ID,
    tenantId: TENANT,
    name: "github",
    slug: "github",
    type: "remote",
    url: "https://api.githubcopilot.com/mcp/",
    enabled: true,
    credentialMode: "none",
    oauthClientId: null,
    approvalState: "draft",
    secretsEnc: null,
    headersEnc: null,
    ...overrides,
  }
}

beforeEach(() => {
  fixtures.clear()
  updates.length = 0
  deletes.length = 0
  auditCalls.length = 0
  provisionCalls.length = 0
  purgeCalls.length = 0
  queueCalls.length = 0
  queueFailure = null
  purgeResult = {
    status: "purged",
    credentialsPurged: 2,
    principalsAffected: 2,
    upstreamRevocation: "succeeded",
    upstreamRevocationReason: null,
    upstreamTokensRevoked: 3,
    upstreamTokensFailed: 0,
  }
  provisionResult = { id: PROVISIONED_OAUTH_CLIENT_ID }
  authResult = {
    tenantId: TENANT,
    userId: "idp:admin",
    email: "admin@ellmgate.invalid",
    roles: ["admins"],
    session: { csrfToken: CSRF_TOKEN },
  }
  csrfFailure = null
  setRows("mcp_server", [storedServer()])
  setRows("tenant", [{ id: TENANT, idpDirectoryId: TENANT_IDP }])
  setRows("mcp_oauth_client", [{ id: OAUTH_CLIENT_ID, tenantId: TENANT, enabled: true, clientId: "Iv1.abc" }])
})

describe("PATCH /api/v1/mcp-servers/[id] — access control", () => {
  test("401 when unauthenticated", async () => {
    authResult = new ApiError(401, "Missing or invalid authentication")
    expect((await put({ name: "renamed" })).status).toBe(401)
    expect(updates).toEqual([])
  })

  test("403 when the caller is not an admin", async () => {
    authResult = new ApiError(403, "Insufficient permissions: admin role required")
    expect((await put({ name: "renamed" })).status).toBe(403)
    expect(updates).toEqual([])
  })

  test("403 when the CSRF token is absent, before anything is written", async () => {
    csrfFailure = new ApiError(403, "CSRF validation failed")
    expect((await put({ name: "renamed" }, { csrf: false })).status).toBe(403)
    expect(updates).toEqual([])
  })

  test("400 for an id that is not a uuid", async () => {
    expect((await put({ name: "renamed" }, { id: "../../etc/passwd" })).status).toBe(400)
    expect(updates).toEqual([])
  })

  test("404 for a server belonging to another tenant", async () => {
    setRows("mcp_server", [])
    const res = await put({ name: "renamed" }, { id: FOREIGN_SERVER_ID })
    expect(res.status).toBe(404)
    expect(updates).toEqual([])
  })
})

describe("PATCH /api/v1/mcp-servers/[id] — credential mode gate", () => {
  test("rejects every unimplemented mode with a typed 422 naming it", async () => {
    for (const credentialMode of unimplementedMcpCredentialModes()) {
      updates.length = 0
      const res = await put({ credentialMode })
      expect(res.status).toBe(422)
      const body = (await res.json()) as {
        error: { code: string; message: string; details: { mode: string; allowedModes: string[] } }
      }
      expect(body.error.code).toBe("mcp_credential_mode_unavailable")
      expect(body.error.message).toBe("This credential mode is not available yet")
      expect(body.error.details).toEqual({ mode: credentialMode, allowedModes: [...MCP_IMPLEMENTED_CREDENTIAL_MODES] })
      expect(updates).toEqual([])
    }
  })

  test("the gate follows the constant on update too", async () => {
    for (const credentialMode of MCP_CREDENTIAL_MODES) {
      updates.length = 0
      const implemented = (MCP_IMPLEMENTED_CREDENTIAL_MODES as readonly string[]).includes(credentialMode)
      const res = await put({
        credentialMode,
        ...(credentialMode === "per_user_oauth" ? { oauthClientId: OAUTH_CLIENT_ID } : {}),
      })
      expect(res.status).toBe(implemented ? 200 : 422)
    }
  })

  test("an untouched credential mode is never re-validated into a rejection", async () => {
    setRows("mcp_server", [storedServer({ credentialMode: "tenant_shared" })])
    const res = await put({ name: "renamed" })
    expect(res.status).toBe(200)
  })
})

describe("PATCH /api/v1/mcp-servers/[id] — per_user_oauth registers its own OAuth client", () => {
  test("registers a client against the stored endpoint when switching a server with none", async () => {
    const res = await put({ credentialMode: "per_user_oauth" })
    expect(res.status).toBe(200)
    expect(provisionCalls).toEqual([{ serverUrl: "https://api.githubcopilot.com/mcp/", label: "github" }])
    expect(updates[0]?.oauthClientId).toBe(PROVISIONED_OAUTH_CLIENT_ID)
    expect(auditCalls[0]?.details).toMatchObject({ oauthClientProvisioned: true })
  })

  test("tells the admin when the provider would not complete the registration, and still updates", async () => {
    provisionResult = {
      id: PROVISIONED_OAUTH_CLIENT_ID,
      registration: "deferred",
      registrationFailure: "unreachable",
    }
    const res = await put({ credentialMode: "per_user_oauth" })
    expect(res.status).toBe(200)
    const body = (await res.json()) as Record<string, unknown> & { data: { oauthRegistration: unknown } }
    expect(body.data.oauthRegistration).toEqual({ status: "deferred", failure: "unreachable" })
    expect(Object.keys(body)).toEqual(["data"])
    expect(updates[0]?.oauthClientId).toBe(PROVISIONED_OAUTH_CLIENT_ID)
    expect(auditCalls[0]?.details).toMatchObject({ oauthClientRegistration: "deferred" })
  })

  test("an update that needs no registration carries no warning", async () => {
    const res = await put({ credentialMode: "per_user_oauth" })
    const body = (await res.json()) as Record<string, unknown> & { data: { oauthRegistration: unknown } }
    expect(Object.keys(body)).toEqual(["data"])
    expect(body.data.oauthRegistration).toEqual({ status: "registered", failure: null })
  })

  test("registers against the endpoint the same request is setting, not the stale one", async () => {
    await put({ credentialMode: "per_user_oauth", url: "https://mcp.atlassian.com/v1/sse" })
    expect(provisionCalls[0]?.serverUrl).toBe("https://mcp.atlassian.com/v1/sse")
  })

  test("422 with the refusal's own code when no client can be registered", async () => {
    provisionResult = new ApiError(
      422,
      "Register an OAuth application with the provider",
      "mcp_oauth_client_manual_required",
    )
    const res = await put({ credentialMode: "per_user_oauth" })
    expect(res.status).toBe(422)
    const body = (await res.json()) as { code?: string; error: string }
    expect(body.error.code).toBe("mcp_oauth_client_manual_required")
    expect(body.error.message).toContain("Register an OAuth application")
    expect(updates).toEqual([])
  })

  test("422 with the PKCE code when the authorisation server offers no PKCE", async () => {
    provisionResult = new ApiError(422, "no PKCE code challenge method", "mcp_oauth_client_pkce_unsupported")
    const res = await put({ credentialMode: "per_user_oauth" })
    expect(res.status).toBe(422)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("mcp_oauth_client_pkce_unsupported")
    expect(updates).toEqual([])
  })

  test("an untouched per-user OAuth server is never re-registered on an unrelated edit", async () => {
    setRows("mcp_server", [storedServer({ credentialMode: "per_user_oauth", oauthClientId: OAUTH_CLIENT_ID })])
    const res = await put({ name: "renamed" })
    expect(res.status).toBe(200)
    expect(provisionCalls).toEqual([])
    expect(updates[0]?.oauthClientId).toBeUndefined()
  })

  test("accepts the switch when the row already carries a usable OAuth client", async () => {
    setRows("mcp_server", [storedServer({ oauthClientId: OAUTH_CLIENT_ID })])
    const res = await put({ credentialMode: "per_user_oauth" })
    expect(res.status).toBe(200)
  })

  test("422 when the OAuth client is explicitly unlinked, rather than silently re-registering one", async () => {
    setRows("mcp_server", [storedServer({ credentialMode: "per_user_oauth", oauthClientId: OAUTH_CLIENT_ID })])
    const res = await put({ oauthClientId: null })
    expect(res.status).toBe(422)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("mcp_oauth_client_required")
    expect(provisionCalls).toEqual([])
    expect(updates).toEqual([])
  })

  test("404 for an OAuth client belonging to another tenant", async () => {
    const res = await put({ credentialMode: "per_user_oauth", oauthClientId: FOREIGN_OAUTH_CLIENT_ID })
    expect(res.status).toBe(404)
    expect(updates).toEqual([])
  })

  test("422 when the linked OAuth client has no pasted client id", async () => {
    setRows("mcp_oauth_client", [{ id: OAUTH_CLIENT_ID, tenantId: TENANT, enabled: true, clientId: "" }])
    const res = await put({ credentialMode: "per_user_oauth", oauthClientId: OAUTH_CLIENT_ID })
    expect(res.status).toBe(422)
    const body = (await res.json()) as { code?: string }
    expect(body.error.code).toBe("mcp_oauth_client_incomplete")
  })
})

describe("PATCH /api/v1/mcp-servers/[id] — the new columns", () => {
  test("refuses to change the slug, because the database makes it immutable", async () => {
    const res = await put({ slug: "renamed" })
    expect(res.status).toBe(400)
    expect(updates).toEqual([])
  })

  test("approves the server on an admin edit, healing a row stranded at draft", async () => {
    const res = await put({ description: "edited" })
    expect(res.status).toBe(200)
    expect(updates[0]?.approvalState).toBe("approved")
    expect(updates[0]?.approvedBy).toBe("user-row-1")
    expect(updates[0]?.approvedByEmail).toBe("admin@ellmgate.invalid")
    expect(updates[0]?.approvedAt).toBeInstanceOf(Date)
  })

  test("leaves the attribution of an already approved server alone, so approvedAt is the first approval", async () => {
    setRows("mcp_server", [storedServer({ approvalState: "approved" })])
    const res = await put({ description: "edited" })
    expect(res.status).toBe(200)
    expect(updates[0]?.approvalState).toBe("approved")
    expect(updates[0]?.approvedBy).toBeUndefined()
    expect(updates[0]?.approvedByEmail).toBeUndefined()
    expect(updates[0]?.approvedAt).toBeUndefined()
  })

  test("leaves an archived server archived, so an edit never revives a decommissioned server", async () => {
    setRows("mcp_server", [storedServer({ approvalState: "archived", enabled: false })])
    const res = await put({ enabled: true })
    expect(res.status).toBe(200)
    expect(updates[0]?.approvalState).toBe("archived")
    expect(updates[0]?.approvedBy).toBeUndefined()
    expect(updates[0]?.approvedAt).toBeUndefined()
  })

  test("400 when a client supplies an approval state, whatever the value", async () => {
    for (const approvalState of ["approved", "draft", "suspended", "archived", "pending_approval", "live"]) {
      updates.length = 0
      expect((await put({ approvalState })).status).toBe(400)
      expect(updates).toEqual([])
    }
  })

  test("audits the resolved approval state on every edit", async () => {
    await put({ description: "edited" })
    const audited = auditCalls.at(-1)
    expect(audited?.details?.operation).toBe("mcp.server.update")
    expect(audited?.details?.approvalState).toBe("approved")
  })

  test("a foreign tenant's server is never approved by this tenant's edit", async () => {
    setRows("mcp_server", [storedServer({ id: FOREIGN_SERVER_ID, tenantId: "22220000-0000-4000-8000-000000000002" })])
    const res = await put({ description: "edited" }, { id: FOREIGN_SERVER_ID })
    expect(res.status).toBe(404)
    expect(updates).toEqual([])
  })

  test("an unauthenticated or non-admin caller never approves anything", async () => {
    authResult = new ApiError(401, "Missing or invalid authentication")
    expect((await put({ description: "edited" })).status).toBe(401)
    authResult = new ApiError(403, "Insufficient permissions: admin role required")
    expect((await put({ description: "edited" })).status).toBe(403)
    expect(updates).toEqual([])
  })

  test("a request without a CSRF token never approves anything", async () => {
    csrfFailure = new ApiError(403, "CSRF validation failed")
    expect((await put({ description: "edited" }, { csrf: false })).status).toBe(403)
    expect(updates).toEqual([])
  })

  test("the per_user_oauth server still needs an OAuth client that could be registered", async () => {
    provisionResult = new ApiError(422, "Register an OAuth application", "mcp_oauth_client_manual_required")
    const res = await put({ credentialMode: "per_user_oauth" })
    expect(res.status).toBe(422)
    expect(updates).toEqual([])
  })

  test("400 for an unknown approval state or an unknown field", async () => {
    expect((await put({ approvalState: "live" })).status).toBe(400)
    expect((await put({ approvedBy: OAUTH_CLIENT_ID })).status).toBe(400)
    expect((await put({ tenantId: "22220000-0000-4000-8000-000000000002" })).status).toBe(400)
    expect(updates).toEqual([])
  })

  test("400 for a non-https url or resource indicator", async () => {
    expect((await put({ url: "http://internal.example/mcp" })).status).toBe(400)
    expect((await put({ resourceIndicator: "http://internal.example/mcp" })).status).toBe(400)
  })

  test("preserves a stored header when the masked sentinel comes back", async () => {
    setRows("mcp_server", [storedServer({ headersEnc: JSON.stringify({ Authorization: "Bearer stored" }) })])
    const res = await put({ headers: { Authorization: MASKED_SENTINEL } })
    expect(res.status).toBe(200)
    expect(JSON.stringify(updates)).toContain("Bearer stored")
    expect(JSON.stringify(updates)).not.toContain(MASKED_SENTINEL)
  })

  test("audits the update", async () => {
    await put({ name: "renamed" })
    expect(auditCalls[0]?.status).toBe(200)
    expect(auditCalls[0]?.details?.operation).toBe("mcp.server.update")
  })

  test("records the credential mode change for the audit trail", async () => {
    await put({ credentialMode: "tenant_shared" })
    expect(auditCalls[0]?.details?.credentialModeFrom).toBe("none")
    expect(auditCalls[0]?.details?.credentialModeTo).toBe("tenant_shared")
  })

  test("purges the stored user credentials when a per-user OAuth server changes credential mode", async () => {
    setRows("mcp_server", [storedServer({ credentialMode: "per_user_oauth", oauthClientId: OAUTH_CLIENT_ID })])
    const res = await put({ credentialMode: "none", oauthClientId: null })
    expect(res.status).toBe(200)
    expect(purgeCalls).toEqual([{ mcpServerId: SERVER_ID, serverName: "github", actor: "admin@ellmgate.invalid" }])
    expect(auditCalls[0]?.details?.credentialPurge).toBe("purged")
    expect(auditCalls[0]?.details?.credentialsPurged).toBe(2)
    const body = (await res.json()) as { data: { credentialPurge?: string } }
    expect(body.data.credentialPurge).toBe("purged")
  })

  test("refuses the credential mode change, before anything is written, when the purge cannot run", async () => {
    setRows("mcp_server", [storedServer({ credentialMode: "per_user_oauth", oauthClientId: OAUTH_CLIENT_ID })])
    purgeResult = new ApiError(503, "the gateway could not purge", "mcp_credential_purge_unavailable")
    const res = await put({ credentialMode: "none", oauthClientId: null })
    expect(res.status).toBe(503)
    expect(updates).toEqual([])
  })

  test("leaves stored credentials alone when the credential mode is unchanged or was never per-user", async () => {
    setRows("mcp_server", [storedServer({ credentialMode: "per_user_oauth", oauthClientId: OAUTH_CLIENT_ID })])
    await put({ name: "renamed" })
    setRows("mcp_server", [storedServer()])
    await put({ credentialMode: "tenant_shared" })
    expect(purgeCalls).toEqual([])
  })
})

describe("PATCH /api/v1/mcp-servers/[id] — call settings from the server form", () => {
  const SETTINGS = {
    connectTimeoutMs: 45_000,
    toolCallTimeoutMs: 120_000,
    annotationTrust: "trusted",
    capturePayloads: true,
  }

  test("saves the timeouts, annotation trust and payload capture together", async () => {
    setRows("mcp_server", [
      storedServer({
        connectTimeoutMs: 30_000,
        toolCallTimeoutMs: 30_000,
        annotationTrust: "untrusted",
        capturePayloads: false,
      }),
    ])
    const res = await put(SETTINGS)
    expect(res.status).toBe(200)
    expect(updates[0]).toMatchObject(SETTINGS)
  })

  test("audits each changed call setting by name without its values, and nothing for an unchanged one", async () => {
    setRows("mcp_server", [
      storedServer({
        connectTimeoutMs: 45_000,
        toolCallTimeoutMs: 30_000,
        annotationTrust: "untrusted",
        capturePayloads: false,
      }),
    ])
    await put(SETTINGS)
    const details = auditCalls.at(-1)?.details
    expect(details).not.toHaveProperty("callSettingsChanged")
    const change = details?.change as { fields: string[]; masked: string[] } | undefined
    expect(change?.fields).toEqual(expect.arrayContaining(["toolCallTimeoutMs", "annotationTrust", "capturePayloads"]))
    expect(change?.fields).not.toContain("connectTimeoutMs")
    expect(JSON.stringify(details)).not.toContain("120000")
  })

  test("records no call settings change when the form sends the stored values back", async () => {
    setRows("mcp_server", [storedServer(SETTINGS)])
    await put(SETTINGS)
    const change = auditCalls.at(-1)?.details?.change as { fields: string[] } | undefined
    expect(change?.fields).not.toEqual(expect.arrayContaining(["toolCallTimeoutMs"]))
    expect(change?.fields).not.toContain("capturePayloads")
  })

  test("400 for a timeout outside 1 to 300 seconds, a fraction, or an unknown trust level", async () => {
    for (const body of [
      { connectTimeoutMs: 999 },
      { toolCallTimeoutMs: 300_001 },
      { toolCallTimeoutMs: 1_500.5 },
      { annotationTrust: "partly" },
      { capturePayloads: "yes" },
    ]) {
      expect((await put(body)).status).toBe(400)
    }
    expect(updates).toEqual([])
  })

  test("401, 403 and CSRF failures change no call setting", async () => {
    authResult = new ApiError(401, "Missing or invalid authentication")
    expect((await put(SETTINGS)).status).toBe(401)
    authResult = new ApiError(403, "Insufficient permissions: admin role required")
    expect((await put(SETTINGS)).status).toBe(403)
    authResult = {
      tenantId: TENANT,
      userId: "idp:admin",
      email: "admin@ellmgate.invalid",
      roles: ["admins"],
      session: { csrfToken: CSRF_TOKEN },
    }
    csrfFailure = new ApiError(403, "CSRF validation failed")
    expect((await put(SETTINGS, { csrf: false })).status).toBe(403)
    expect(updates).toEqual([])
  })

  test("a foreign tenant's server keeps its call settings", async () => {
    setRows("mcp_server", [storedServer({ id: FOREIGN_SERVER_ID, tenantId: "22220000-0000-4000-8000-000000000002" })])
    expect((await put(SETTINGS, { id: FOREIGN_SERVER_ID })).status).toBe(404)
    expect(updates).toEqual([])
  })
})

describe("GET and DELETE /api/v1/mcp-servers/[id]", () => {
  test("GET 404 for another tenant's server and never leaks secret material", async () => {
    setRows("mcp_server", [])
    const res = await GET({ request: makeRequest("GET"), params: { id: FOREIGN_SERVER_ID } } as never)
    expect(res.status).toBe(404)
  })

  test("GET 400 for an id that is not a uuid", async () => {
    const res = await GET({ request: makeRequest("GET"), params: { id: "../../etc/passwd" } } as never)
    expect(res.status).toBe(400)
  })

  test("GET exposes the control-plane columns", async () => {
    setRows("mcp_server", [
      storedServer({ credentialMode: "per_user_oauth", oauthClientId: OAUTH_CLIENT_ID, approvalState: "approved" }),
    ])
    const res = await GET({ request: makeRequest("GET"), params: { id: SERVER_ID } } as never)
    const body = (await res.json()) as { data: Record<string, unknown> }
    expect(body.data.slug).toBe("github")
    expect(body.data.credentialMode).toBe("per_user_oauth")
    expect(body.data.approvalState).toBe("approved")
  })

  test("DELETE 403 without CSRF and 404 for another tenant's server", async () => {
    csrfFailure = new ApiError(403, "CSRF validation failed")
    const forbidden = await DELETE({
      request: makeRequest("DELETE", undefined, { csrf: false }),
      params: { id: SERVER_ID },
    } as never)
    expect(forbidden.status).toBe(403)
    expect(deletes).toEqual([])

    csrfFailure = null
    setRows("mcp_server", [])
    const missing = await DELETE({ request: makeRequest("DELETE"), params: { id: FOREIGN_SERVER_ID } } as never)
    expect(missing.status).toBe(404)
  })

  test("DELETE 400 for an id that is not a uuid", async () => {
    const res = await DELETE({ request: makeRequest("DELETE"), params: { id: "nope" } } as never)
    expect(res.status).toBe(400)
    expect(deletes).toEqual([])
  })
})

describe("PATCH /api/v1/mcp-servers/[id] — a save that can change the answer queues a run", () => {
  test("the queue sees the stored row as the before state and the saved row as the after state", async () => {
    setRows("mcp_server", [storedServer({ url: "https://one.example/mcp", approvalState: "approved" })])
    await put({ url: "https://two.example/mcp" })
    expect(queueCalls).toHaveLength(1)
    expect(queueCalls[0].tenantId).toBe(TENANT)
    expect(queueCalls[0].mcpServerId).toBe(SERVER_ID)
    expect(queueCalls[0].before).toMatchObject({ url: "https://one.example/mcp" })
    expect(queueCalls[0].after).toMatchObject({ url: "https://two.example/mcp" })
  })

  test("headers reach the queue as plaintext maps, so a fresh ciphertext cannot read as a change", async () => {
    setRows("mcp_server", [
      storedServer({ headersEnc: JSON.stringify({ "X-Api-Version": "1" }), approvalState: "approved" }),
    ])
    await put({ name: "renamed" })
    expect(queueCalls[0].before).toMatchObject({ headers: { "X-Api-Version": "1" } })
    expect(queueCalls[0].after).toMatchObject({ headers: { "X-Api-Version": "1" } })
  })

  test("a submitted header change reaches the queue as the merged plaintext", async () => {
    setRows("mcp_server", [storedServer({ headers: { "X-Api-Version": "1" }, approvalState: "approved" })])
    await put({ headers: { "X-Api-Version": "2" } })
    expect(queueCalls[0].after).toMatchObject({ headers: { "X-Api-Version": "2" } })
  })

  test("replacing the shared credential is reported as a credential change", async () => {
    setRows("mcp_server", [storedServer({ credentialMode: "tenant_shared", approvalState: "approved" })])
    await put({ tenantCredential: { value: "new-shared-token" } })
    expect(queueCalls[0].credentialTouched).toBe(true)
  })

  test("clearing the shared credential by leaving the mode is reported as a credential change", async () => {
    setRows("mcp_server", [
      storedServer({ credentialMode: "tenant_shared", tenantCredentialEnc: "cipher", approvalState: "approved" }),
    ])
    await put({ credentialMode: "none" })
    expect(queueCalls[0].credentialTouched).toBe(true)
  })

  test("a rename reports no credential change", async () => {
    setRows("mcp_server", [storedServer({ approvalState: "approved", tenantCredentialEnc: null })])
    await put({ name: "renamed" })
    expect(queueCalls[0].credentialTouched).toBe(false)
  })

  test("nothing the queue is told carries secret material", async () => {
    setRows("mcp_server", [storedServer({ credentialMode: "tenant_shared", approvalState: "approved" })])
    await put({ tenantCredential: { value: "new-shared-token" } })
    expect(JSON.stringify(queueCalls[0])).not.toContain("new-shared-token")
  })

  test("a queue failure never fails the save", async () => {
    setRows("mcp_server", [storedServer({ approvalState: "approved" })])
    queueFailure = new Error("database unavailable")
    expect((await put({ name: "renamed" })).status).toBe(200)
  })

  test("the queue is asked only after the row has been updated", () => {
    const source = readFileSync(join((import.meta as ImportMeta & { dir: string }).dir, "+server.ts"), "utf8")
    const handler = source.slice(source.indexOf("export const PATCH"))
    expect(handler.indexOf(".returning()")).toBeGreaterThan(-1)
    expect(handler.indexOf(".returning()")).toBeLessThan(handler.indexOf("queueMcpDiscoveryForSave("))
  })
})

describe("DELETE /api/v1/mcp-servers/[id] — purging the gateway's per-user credentials", () => {
  function del(id = SERVER_ID): Promise<Response> {
    return DELETE({ request: makeRequest("DELETE"), params: { id } } as never)
  }

  test("asks the gateway to purge before the server row is deleted", async () => {
    const res = await del()
    expect(res.status).toBe(200)
    expect(purgeCalls).toEqual([
      {
        mcpServerId: SERVER_ID,
        serverName: "github",
        actor: "admin@ellmgate.invalid",
      },
    ])
    expect(deletes).toEqual(["mcp_server"])
  })

  test("puts no tenant on the wire: the gateway purges for its own deployment tenant", async () => {
    await del()
    expect(Object.keys(purgeCalls[0] ?? {}).sort()).toEqual(["actor", "mcpServerId", "serverName"])
  })

  test("refuses a session tenant that is not the deployment tenant before asking the gateway", async () => {
    setRows("tenant", [{ id: "99990000-0000-4000-8000-000000000099", idpDirectoryId: TENANT_IDP }])
    const res = await del()
    expect(res.status).toBe(403)
    expect(purgeCalls).toEqual([])
    expect(deletes).toEqual([])
  })

  test("leaves the server in place when the gateway cannot be asked", async () => {
    purgeResult = new ApiError(503, "gateway unreachable", "mcp_credential_purge_unavailable")
    const res = await del()
    expect(res.status).toBe(503)
    const body = (await res.json()) as { code?: string }
    expect(body.error.code).toBe("mcp_credential_purge_unavailable")
    expect(deletes).toEqual([])
    expect(auditCalls).toEqual([])
  })

  test("never asks the gateway about a server this tenant does not own", async () => {
    setRows("mcp_server", [])
    const res = await del(FOREIGN_SERVER_ID)
    expect(res.status).toBe(404)
    expect(purgeCalls).toEqual([])
    expect(deletes).toEqual([])
  })

  test("never asks the gateway when the id is not a uuid", async () => {
    const res = await del("../../etc/passwd")
    expect(res.status).toBe(400)
    expect(purgeCalls).toEqual([])
  })

  test("never asks the gateway without CSRF or an admin role", async () => {
    csrfFailure = new ApiError(403, "CSRF validation failed")
    const forbidden = await DELETE({
      request: makeRequest("DELETE", undefined, { csrf: false }),
      params: { id: SERVER_ID },
    } as never)
    expect(forbidden.status).toBe(403)
    expect(purgeCalls).toEqual([])

    csrfFailure = null
    authResult = new ApiError(403, "Insufficient permissions: admin role required")
    const denied = await del()
    expect(denied.status).toBe(403)
    expect(purgeCalls).toEqual([])
  })

  test("records what was purged in the delete audit entry", async () => {
    await del()
    expect(auditCalls[0]?.details?.operation).toBe("mcp.server.delete")
    expect(auditCalls[0]?.details?.credentialPurge).toBe("purged")
    expect(auditCalls[0]?.details?.credentialsPurged).toBe(2)
    expect(auditCalls[0]?.details?.principalsAffected).toBe(2)
    expect(auditCalls[0]?.details?.upstreamRevocation).toBe("succeeded")
  })

  test("records a partial upstream revocation rather than reporting a clean delete", async () => {
    purgeResult = {
      status: "purged",
      credentialsPurged: 3,
      principalsAffected: 3,
      upstreamRevocation: "failed",
      upstreamRevocationReason: null,
      upstreamTokensRevoked: 4,
      upstreamTokensFailed: 2,
    }
    const res = await del()
    const body = (await res.json()) as { data: Record<string, unknown> }
    expect(body.data.upstreamRevocation).toBe("failed")
    expect(body.data.upstreamTokensFailed).toBe(2)
    expect(auditCalls[0]?.details?.upstreamRevocation).toBe("failed")
    expect(auditCalls[0]?.details?.upstreamTokensFailed).toBe(2)
  })

  test("tells the caller what happened to the credentials, not only that the row went", async () => {
    const res = await del()
    const body = (await res.json()) as Record<string, unknown> & { data: Record<string, unknown> }
    expect(Object.keys(body)).toEqual(["data"])
    expect(body.data).toEqual({
      credentialPurge: "purged",
      credentialsPurged: 2,
      principalsAffected: 2,
      upstreamRevocation: "succeeded",
      upstreamRevocationReason: null,
      upstreamTokensRevoked: 3,
      upstreamTokensFailed: 0,
    })
  })

  test("says so plainly when no gateway is configured to hold credentials", async () => {
    purgeResult = { status: "skipped", reason: "gateway_not_configured" }
    const res = await del()
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: Record<string, unknown> }
    expect(body.data.credentialPurge).toBe("skipped")
    expect(body.data.credentialPurgeReason).toBe("gateway_not_configured")
    expect(auditCalls[0]?.details?.credentialPurge).toBe("skipped")
    expect(deletes).toEqual(["mcp_server"])
  })

  test("refuses rather than deleting when the tenant cannot be named to the gateway", async () => {
    setRows("tenant", [])
    const res = await del()
    expect(res.status).toBe(503)
    expect(purgeCalls).toEqual([])
    expect(deletes).toEqual([])
  })
})
