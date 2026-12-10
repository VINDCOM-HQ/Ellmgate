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
const OAUTH_CLIENT_ID = "11110000-0000-4000-8000-0000000000f1"
const FOREIGN_OAUTH_CLIENT_ID = "22220000-0000-4000-8000-0000000000f2"
const PROVISIONED_OAUTH_CLIENT_ID = "11110000-0000-4000-8000-0000000000f9"
const CSRF_TOKEN = "csrf-token-abc"
const NEW_SERVER_ID = "11110000-0000-4000-8000-0000000000c1"

type Row = Record<string, unknown>

const fixtures = new Map<string, Row[]>()
const inserts: Array<{ table: string; values: Row }> = []
const auditCalls: Array<{ status: number; details?: Record<string, unknown> }> = []
const provisionCalls: Array<{ serverUrl: string | null; label: string }> = []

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
    insert(table: unknown) {
      const tableName = getTableName(table as never)
      return {
        values(values: Row) {
          inserts.push({ table: tableName, values })
          const builder = {
            returning: async () => [{ id: NEW_SERVER_ID, ...values }],
            onConflictDoNothing: () => builder,
            then(resolve: (value: unknown) => unknown) {
              return Promise.resolve(resolve(undefined))
            },
          }
          return builder
        },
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
    return "created"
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

const { GET, POST } = await import("./+server")

function makeRequest(method: string, body?: unknown, options?: { csrf?: boolean }): Request {
  const headers: Record<string, string> = { "Content-Type": "application/json" }
  if (options?.csrf !== false) headers["x-csrf-token"] = CSRF_TOKEN
  return new Request("https://console.example/api/v1/mcp-servers", {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

async function post(body: unknown, options?: { csrf?: boolean }): Promise<Response> {
  return POST({ request: makeRequest("POST", body, options) } as never)
}

function validBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { name: "github", url: "https://api.githubcopilot.com/mcp/", ...overrides }
}

beforeEach(() => {
  fixtures.clear()
  inserts.length = 0
  auditCalls.length = 0
  provisionCalls.length = 0
  queueCalls.length = 0
  queueFailure = null
  provisionResult = { id: PROVISIONED_OAUTH_CLIENT_ID }
  authResult = {
    tenantId: TENANT,
    userId: "idp:admin",
    email: "admin@ellmgate.invalid",
    roles: ["admins"],
    session: { csrfToken: CSRF_TOKEN },
  }
  csrfFailure = null
  setRows("mcp_server", [])
  setRows("mcp_oauth_client", [{ id: OAUTH_CLIENT_ID, tenantId: TENANT, enabled: true, clientId: "Iv1.abc" }])
})

describe("POST /api/v1/mcp-servers — access control", () => {
  test("401 when unauthenticated", async () => {
    authResult = new ApiError(401, "Missing or invalid authentication")
    expect((await post(validBody())).status).toBe(401)
    expect(inserts).toEqual([])
  })

  test("403 when the caller is not an admin", async () => {
    authResult = new ApiError(403, "Insufficient permissions: admin role required")
    expect((await post(validBody())).status).toBe(403)
    expect(inserts).toEqual([])
  })

  test("403 when the CSRF token is absent, before anything is written", async () => {
    csrfFailure = new ApiError(403, "CSRF validation failed")
    expect((await post(validBody(), { csrf: false })).status).toBe(403)
    expect(inserts).toEqual([])
  })

  test("the row is written under the caller's tenant, never a supplied one", async () => {
    await post(validBody({ tenantId: "22220000-0000-4000-8000-000000000002" }))
    expect(inserts).toEqual([])
    await post(validBody())
    expect(inserts[0]?.values.tenantId).toBe(TENANT)
  })
})

describe("POST /api/v1/mcp-servers — credential mode gate", () => {
  test("accepts exactly the implemented modes", async () => {
    for (const credentialMode of MCP_IMPLEMENTED_CREDENTIAL_MODES) {
      inserts.length = 0
      const body = validBody({
        credentialMode,
        ...(credentialMode === "per_user_oauth" ? { oauthClientId: OAUTH_CLIENT_ID } : {}),
      })
      const res = await post(body)
      expect(res.status).toBe(201)
      expect(inserts[0]?.values.credentialMode).toBe(credentialMode)
    }
  })

  test("rejects every unimplemented mode with a typed 422 naming it", async () => {
    const rejected = unimplementedMcpCredentialModes()
    expect([...rejected]).toEqual(["ema", "identity_forward"])
    for (const credentialMode of rejected) {
      inserts.length = 0
      const res = await post(validBody({ credentialMode }))
      expect(res.status).toBe(422)
      const body = (await res.json()) as {
        error: { code: string; message: string; details: { mode: string; allowedModes: string[] } }
      }
      expect(body.error.code).toBe("mcp_credential_mode_unavailable")
      expect(body.error.message).toBe("This credential mode is not available yet")
      expect(body.error.details).toEqual({ mode: credentialMode, allowedModes: [...MCP_IMPLEMENTED_CREDENTIAL_MODES] })
      expect(inserts).toEqual([])
    }
  })

  test("the gate follows the constant rather than a hardcoded list in the route", async () => {
    for (const credentialMode of MCP_CREDENTIAL_MODES) {
      inserts.length = 0
      const implemented = (MCP_IMPLEMENTED_CREDENTIAL_MODES as readonly string[]).includes(credentialMode)
      const res = await post(
        validBody({
          credentialMode,
          ...(credentialMode === "per_user_oauth" ? { oauthClientId: OAUTH_CLIENT_ID } : {}),
        }),
      )
      expect(res.status).toBe(implemented ? 201 : 422)
    }
  })

  test("no route source names an unimplemented mode, so the constant is the only control", () => {
    const here = (import.meta as ImportMeta & { dir: string }).dir
    for (const path of [join(here, "+server.ts"), join(here, "[id]", "+server.ts")]) {
      const source = readFileSync(path, "utf8")
      for (const mode of unimplementedMcpCredentialModes()) {
        expect(source).not.toContain(`"${mode}"`)
        expect(source).not.toContain(`'${mode}'`)
      }
      expect(source).toContain("assertImplementedMcpCredentialMode")
    }
  })

  test("400 for a value that is not a credential mode at all", async () => {
    expect((await post(validBody({ credentialMode: "root" }))).status).toBe(400)
  })
})

describe("POST /api/v1/mcp-servers — per_user_oauth registers its own OAuth client", () => {
  test("registers a client against the server's own endpoint when none is supplied", async () => {
    const res = await post(validBody({ credentialMode: "per_user_oauth" }))
    expect(res.status).toBe(201)
    expect(provisionCalls).toEqual([{ serverUrl: "https://api.githubcopilot.com/mcp/", label: "github" }])
    expect(inserts[0]?.values.oauthClientId).toBe(PROVISIONED_OAUTH_CLIENT_ID)
  })

  test("records the automatic registration in the audit trail", async () => {
    await post(validBody({ credentialMode: "per_user_oauth" }))
    expect(auditCalls[0]?.details).toMatchObject({ oauthClientLinked: true, oauthClientProvisioned: true })
  })

  test("tells the admin when the provider would not complete the registration, and still saves", async () => {
    provisionResult = {
      id: PROVISIONED_OAUTH_CLIENT_ID,
      registration: "deferred",
      registrationFailure: "unreachable",
    }
    const res = await post(validBody({ credentialMode: "per_user_oauth" }))
    expect(res.status).toBe(201)
    const body = (await res.json()) as Record<string, unknown> & { data: { oauthRegistration: unknown } }
    expect(body.data.oauthRegistration).toEqual({ status: "deferred", failure: "unreachable" })
    expect(Object.keys(body)).toEqual(["data"])
    expect(JSON.stringify(body)).not.toContain("Gateway will register")
    expect(auditCalls[0]?.details).toMatchObject({ oauthClientRegistration: "deferred" })
  })

  test("a registration that completed carries no warning and is audited as registered", async () => {
    const res = await post(validBody({ credentialMode: "per_user_oauth" }))
    const body = (await res.json()) as Record<string, unknown> & { data: { oauthRegistration: unknown } }
    expect(Object.keys(body)).toEqual(["data"])
    expect(body.data.oauthRegistration).toEqual({ status: "registered", failure: null })
    expect(auditCalls[0]?.details).toMatchObject({ oauthClientRegistration: "registered" })
  })

  test("does not register anything for a mode that is not per-user OAuth", async () => {
    await post(validBody({ credentialMode: "tenant_shared", tenantCredential: { value: "sk-test-key" } }))
    expect(provisionCalls).toEqual([])
  })

  test("does not register a second client when one is already linked", async () => {
    await post(validBody({ credentialMode: "per_user_oauth", oauthClientId: OAUTH_CLIENT_ID }))
    expect(provisionCalls).toEqual([])
    expect(auditCalls[0]?.details).toMatchObject({ oauthClientProvisioned: false })
  })

  test("422 with the refusal's own code when no client can be registered", async () => {
    provisionResult = new ApiError(
      422,
      "Register an OAuth application with the provider",
      "mcp_oauth_client_manual_required",
    )
    const res = await post(validBody({ credentialMode: "per_user_oauth" }))
    expect(res.status).toBe(422)
    const body = (await res.json()) as { code?: string; error: string }
    expect(body.error.code).toBe("mcp_oauth_client_manual_required")
    expect(body.error.message).toContain("Register an OAuth application")
    expect(inserts).toEqual([])
  })

  test("503 with Retry-After when the gateway cannot be asked for the authorisation server", async () => {
    provisionResult = new ApiError(
      503,
      "The Gateway could not be asked for this server's OAuth authorisation server",
      "mcp_oauth_discovery_unavailable",
      { retryAfterSeconds: 30 },
    )
    const res = await post(validBody({ credentialMode: "per_user_oauth" }))
    expect(res.status).toBe(503)
    expect(res.headers.get("retry-after")).toBe("30")
    const body = (await res.json()) as { error: { code: string } }
    expect(body.error.code).toBe("mcp_oauth_discovery_unavailable")
    expect(inserts).toEqual([])
  })

  test("422 with the PKCE code when the authorisation server offers no PKCE", async () => {
    provisionResult = new ApiError(
      422,
      "The authorisation server advertises no PKCE code challenge method",
      "mcp_oauth_client_pkce_unsupported",
    )
    const res = await post(validBody({ credentialMode: "per_user_oauth" }))
    expect(res.status).toBe(422)
    const body = (await res.json()) as { code?: string }
    expect(body.error.code).toBe("mcp_oauth_client_pkce_unsupported")
    expect(inserts).toEqual([])
  })

  test("404 when the OAuth client belongs to another tenant", async () => {
    const res = await post(validBody({ credentialMode: "per_user_oauth", oauthClientId: FOREIGN_OAUTH_CLIENT_ID }))
    expect(res.status).toBe(404)
    expect(inserts).toEqual([])
  })

  test("422 when the linked OAuth client is disabled", async () => {
    setRows("mcp_oauth_client", [{ id: OAUTH_CLIENT_ID, tenantId: TENANT, enabled: false, clientId: "Iv1.abc" }])
    const res = await post(validBody({ credentialMode: "per_user_oauth", oauthClientId: OAUTH_CLIENT_ID }))
    expect(res.status).toBe(422)
    expect(inserts).toEqual([])
  })

  test("422 when the linked OAuth client has no pasted client id", async () => {
    setRows("mcp_oauth_client", [{ id: OAUTH_CLIENT_ID, tenantId: TENANT, enabled: true, clientId: "" }])
    const res = await post(validBody({ credentialMode: "per_user_oauth", oauthClientId: OAUTH_CLIENT_ID }))
    expect(res.status).toBe(422)
    const body = (await res.json()) as { code?: string }
    expect(body.error.code).toBe("mcp_oauth_client_incomplete")
    expect(inserts).toEqual([])
  })

  test("accepts per_user_oauth once a usable OAuth client is linked", async () => {
    const res = await post(validBody({ credentialMode: "per_user_oauth", oauthClientId: OAUTH_CLIENT_ID }))
    expect(res.status).toBe(201)
    expect(inserts[0]?.values.oauthClientId).toBe(OAUTH_CLIENT_ID)
  })

  test("an OAuth client may be linked without per_user_oauth", async () => {
    const res = await post(validBody({ oauthClientId: OAUTH_CLIENT_ID }))
    expect(res.status).toBe(201)
  })
})

describe("POST /api/v1/mcp-servers — the new columns", () => {
  test("accepts a slug and validates it against the database pattern", async () => {
    expect((await post(validBody({ slug: "github" }))).status).toBe(201)
    expect(inserts[0]?.values.slug).toBe("github")
    for (const slug of ["Bad Slug", "-lead", "under_score", "a".repeat(65)]) {
      inserts.length = 0
      expect((await post(validBody({ slug }))).status).toBe(400)
      expect(inserts).toEqual([])
    }
  })

  test("409 when the name or slug already exists in this tenant", async () => {
    setRows("mcp_server", [{ id: "existing", tenantId: TENANT, name: "github", slug: "github" }])
    expect((await post(validBody({ name: "github" }))).status).toBe(409)
    expect((await post(validBody({ name: "other", slug: "github" }))).status).toBe(409)
    expect(inserts).toEqual([])
  })

  test("approves the server it creates, because an admin configuring it is the approval", async () => {
    await post(validBody())
    expect(inserts[0]?.values.approvalState).toBe("approved")
  })

  test("records who approved it and when, so the row carries its own attribution", async () => {
    await post(validBody())
    expect(inserts[0]?.values.approvedBy).toBe("user-row-1")
    expect(inserts[0]?.values.approvedByEmail).toBe("admin@ellmgate.invalid")
    expect(inserts[0]?.values.approvedAt).toBeInstanceOf(Date)
  })

  test("400 when a client supplies an approval state, so no server can be created out of reach", async () => {
    for (const approvalState of ["draft", "approved", "suspended", "archived", "pending_approval", "live"]) {
      inserts.length = 0
      expect((await post(validBody({ approvalState }))).status).toBe(400)
      expect(inserts).toEqual([])
    }
  })

  test("no route source can strand a new server at draft", () => {
    const here = (import.meta as ImportMeta & { dir: string }).dir
    for (const path of [join(here, "+server.ts"), join(here, "[id]", "+server.ts")]) {
      const source = readFileSync(path, "utf8")
      expect(source).not.toContain('"draft"')
      expect(source).not.toContain("'draft'")
      expect(source).not.toContain("body.approvalState")
    }
  })

  test("the created server is approved but still cannot use per_user_oauth when no client can be registered", async () => {
    provisionResult = new ApiError(422, "Register an OAuth application", "mcp_oauth_client_manual_required")
    const res = await post(validBody({ credentialMode: "per_user_oauth" }))
    expect(res.status).toBe(422)
    expect(inserts).toEqual([])
  })

  test("carries the requested scopes and resource indicator", async () => {
    await post(
      validBody({ requestedScopes: ["repo", "read:org"], resourceIndicator: "https://api.githubcopilot.com/mcp/" }),
    )
    expect(inserts[0]?.values.requestedScopes).toEqual(["repo", "read:org"])
    expect(inserts[0]?.values.resourceIndicator).toBe("https://api.githubcopilot.com/mcp/")
  })

  test("400 for a non-https endpoint, an unknown field, or a missing url", async () => {
    expect((await post(validBody({ url: "http://internal.example/mcp" }))).status).toBe(400)
    expect((await post(validBody({ approvedBy: OAUTH_CLIENT_ID }))).status).toBe(400)
    expect((await post({ name: "github" })).status).toBe(400)
    expect(inserts).toEqual([])
  })

  test("400 for a non-https resource indicator", async () => {
    expect((await post(validBody({ resourceIndicator: "http://api.example/mcp" }))).status).toBe(400)
  })

  test("never accepts a stdio command surface", async () => {
    expect((await post(validBody({ command: ["npx"] }))).status).toBe(400)
    expect((await post(validBody({ type: "local" }))).status).toBe(400)
    expect((await post(validBody({ type: "sse" }))).status).toBe(400)
  })

  test("audits the creation, naming the approval state it wrote", async () => {
    await post(validBody())
    expect(auditCalls[0]?.status).toBe(201)
    expect(auditCalls[0]?.details?.operation).toBe("mcp.server.create")
    expect(auditCalls[0]?.details?.approvalState).toBe("approved")
    const change = auditCalls[0]?.details?.change as { fields: string[]; masked: string[] } | undefined
    expect(change?.fields).toEqual(expect.arrayContaining(["name", "url", "credentialMode", "approvalState"]))
    expect(change?.masked).toEqual(["env", "approvedByEmail"])
  })
})

describe("POST /api/v1/mcp-servers — a configured server is available to the tenant", () => {
  function grantInserts() {
    return inserts.filter((entry) => entry.table === "mcp_server_grant")
  }

  test("creating a server writes a tenant-wide allow grant in the same request, so no second step is needed", async () => {
    await post(validBody())
    expect(grantInserts()).toHaveLength(1)
    const grant = grantInserts()[0]!.values
    expect(grant.mcpServerId).toBe(NEW_SERVER_ID)
    expect(grant.principalType).toBe("tenant_default")
    expect(grant.effect).toBe("allow")
    expect(grant.enabled).toBe(true)
  })

  test("the grant is written under the caller's tenant, never a supplied one", async () => {
    await post(validBody({ tenantId: "22220000-0000-4000-8000-000000000002" }))
    expect(grantInserts()).toEqual([])
    await post(validBody())
    expect(grantInserts()[0]?.values.tenantId).toBe(TENANT)
  })

  test("the grant names no narrowing principal, so department, persona and user grants stay free to narrow", async () => {
    await post(validBody())
    const grant = grantInserts()[0]!.values
    expect(grant.principalUserId).toBeNull()
    expect(grant.principalRoleId).toBeNull()
    expect(grant.principalDepartmentId).toBeNull()
    expect(grant.principalAgentPersonaId).toBeNull()
    expect(grant.principalIntegrationAccessKeyId).toBeNull()
  })

  test("an unauthenticated, unauthorised or CSRF-less caller writes no grant", async () => {
    authResult = new ApiError(401, "Missing or invalid authentication")
    await post(validBody())
    authResult = new ApiError(403, "Insufficient permissions: admin role required")
    await post(validBody())
    authResult = {
      tenantId: TENANT,
      userId: "idp:admin",
      email: "admin@ellmgate.invalid",
      roles: ["admins"],
      session: { csrfToken: CSRF_TOKEN },
    }
    csrfFailure = new ApiError(403, "CSRF validation failed")
    await post(validBody(), { csrf: false })
    expect(grantInserts()).toEqual([])
  })

  test("the audit trail records that the tenant-wide grant was seeded", async () => {
    await post(validBody())
    expect(auditCalls[0]?.details?.tenantDefaultGrantSeeded).toBe(true)
  })
})

describe("POST /api/v1/mcp-servers — a new server is queued for discovery, not left empty", () => {
  test("creating a server asks for a discovery run with no prior state", async () => {
    await post(validBody({ credentialMode: "tenant_shared", tenantCredential: { value: "shared-token" } }))
    expect(queueCalls).toHaveLength(1)
    expect(queueCalls[0].tenantId).toBe(TENANT)
    expect(queueCalls[0].mcpServerId).toBe(NEW_SERVER_ID)
    expect(queueCalls[0].before).toBeNull()
  })

  test("the queued state is the row that was written, so the queue decides on real values", async () => {
    await post(validBody({ credentialMode: "none", connectTimeoutMs: 12_000, headers: { "X-Api-Version": "1" } }))
    expect(queueCalls[0].after).toMatchObject({
      type: "remote",
      url: "https://api.githubcopilot.com/mcp/",
      credentialMode: "none",
      enabled: true,
      approvalState: "approved",
      connectTimeoutMs: 12_000,
      headers: { "X-Api-Version": "1" },
    })
  })

  test("the queued state carries no secret material", async () => {
    await post(validBody({ credentialMode: "tenant_shared", tenantCredential: { value: "shared-token" } }))
    expect(JSON.stringify(queueCalls[0])).not.toContain("shared-token")
  })

  test("a per-user OAuth server is handed to the queue, which refuses it, and the save still succeeds", async () => {
    const res = await post(validBody({ credentialMode: "per_user_oauth", oauthClientId: OAUTH_CLIENT_ID }))
    expect(res.status).toBe(201)
    expect(queueCalls[0].after).toMatchObject({ credentialMode: "per_user_oauth" })
  })

  test("a queue failure never fails the create", async () => {
    queueFailure = new Error("database unavailable")
    const res = await post(validBody())
    expect(res.status).toBe(201)
  })

  test("the queue is asked for after the row exists, so it can never queue a server that was not created", async () => {
    const source = readFileSync(join((import.meta as ImportMeta & { dir: string }).dir, "+server.ts"), "utf8")
    const post = source.slice(source.indexOf("export const POST"))
    expect(post.indexOf(".returning()")).toBeGreaterThan(-1)
    expect(post.indexOf(".returning()")).toBeLessThan(post.indexOf("queueMcpDiscoveryForSave("))
  })
})

describe("GET /api/v1/mcp-servers — discovery health travels with the row", () => {
  test("a server with a failing discovery run reports the status, the reason and the next attempt", async () => {
    setRows("mcp_server", [{ id: "srv-1", tenantId: TENANT, name: "context7", slug: "context7" }])
    setRows("mcp_server_discovery", [
      {
        tenantId: TENANT,
        mcpServerId: "srv-1",
        discoveryStatus: "error",
        syncError: "Could not reach the MCP endpoint",
        lastSyncedAt: null,
        lastAttemptedAt: new Date("2026-09-11T08:00:00.000Z"),
        nextAttemptAt: new Date("2026-09-11T08:20:00.000Z"),
        consecutiveFailureCount: 3,
      },
    ])
    const res = await GET({ request: makeRequest("GET") } as never)
    const body = (await res.json()) as { data: Array<Record<string, unknown>> }
    const discovery = body.data[0]?.discovery as Record<string, unknown>
    expect(discovery.status).toBe("error")
    expect(discovery.syncError).toBe("Could not reach the MCP endpoint")
    expect(discovery.consecutiveFailureCount).toBe(3)
    expect(discovery.nextAttemptAt).toBe("2026-09-11T08:20:00.000Z")
    expect(discovery.lastSyncedAt).toBeNull()
  })

  test("a server that has never been attempted reports a pending discovery rather than nothing", async () => {
    setRows("mcp_server", [{ id: "srv-1", tenantId: TENANT, name: "context7", slug: "context7" }])
    setRows("mcp_server_discovery", [])
    const res = await GET({ request: makeRequest("GET") } as never)
    const body = (await res.json()) as { data: Array<Record<string, unknown>> }
    const discovery = body.data[0]?.discovery as Record<string, unknown>
    expect(discovery.status).toBe("pending")
    expect(discovery.lastAttemptedAt).toBeNull()
    expect(discovery.consecutiveFailureCount).toBe(0)
  })

  test("the discovery rows are read under the caller's tenant, never a supplied one", () => {
    const source = readFileSync(join((import.meta as ImportMeta & { dir: string }).dir, "+server.ts"), "utf8")
    const query = /mcpServerDiscoveryTable\)([\s\S]*?)\n\n/.exec(source)?.[0] ?? ""
    expect(query).toContain("eq(mcpServerDiscoveryTable.tenantId, auth.tenantId)")
  })
})

describe("GET /api/v1/mcp-servers", () => {
  const listRequest = (query: string) => new Request(`https://console.example/api/v1/mcp-servers${query}`)

  test("pages the servers by cursor in name order", async () => {
    setRows("mcp_server", [
      { id: "srv-2", tenantId: TENANT, name: "zeta", slug: "zeta" },
      { id: "srv-1", tenantId: TENANT, name: "alpha", slug: "alpha" },
    ])
    const first = (await (await GET({ request: listRequest("?limit=1") } as never)).json()) as {
      data: Array<{ id: string }>
      nextCursor: string
    }
    expect(first.data.map((row) => row.id)).toEqual(["srv-1"])
    const second = (await (
      await GET({ request: listRequest(`?limit=1&cursor=${first.nextCursor}`) } as never)
    ).json()) as { data: Array<{ id: string }>; nextCursor: string | null }
    expect(second.data.map((row) => row.id)).toEqual(["srv-2"])
    expect(second.nextCursor).toBeNull()
  })

  test.each([["?limit=0"], ["?limit=201"], ["?offset=1"], ["?cursor=%21"]])("400 for %s", async (query) => {
    expect((await GET({ request: listRequest(query) } as never)).status).toBe(400)
  })

  test("401 when unauthenticated", async () => {
    authResult = new ApiError(401, "Missing or invalid authentication")
    const res = await GET({ request: makeRequest("GET") } as never)
    expect(res.status).toBe(401)
  })

  test("exposes the control-plane columns and no secret material", async () => {
    setRows("mcp_server", [
      {
        id: "srv-1",
        tenantId: TENANT,
        name: "github",
        slug: "github",
        credentialMode: "per_user_oauth",
        approvalState: "approved",
        oauthClientId: OAUTH_CLIENT_ID,
        secretsEnc: JSON.stringify({ TOKEN: "super-secret" }),
        headersEnc: null,
      },
    ])
    const res = await GET({ request: makeRequest("GET") } as never)
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).not.toContain("super-secret")
    const body = JSON.parse(text) as { data: Array<Record<string, unknown>> }
    expect(body.data[0]?.slug).toBe("github")
    expect(body.data[0]?.credentialMode).toBe("per_user_oauth")
    expect(body.data[0]?.approvalState).toBe("approved")
    expect(body.data[0]?.oauthClientId).toBe(OAUTH_CLIENT_ID)
    expect(body.data[0]?.secretsEnc).toBeUndefined()
  })

  test("reports how many live tools each server has, so an admin can see discovery has never run", async () => {
    setRows("mcp_server", [
      { id: "srv-1", tenantId: TENANT, name: "github", slug: "github" },
      { id: "srv-2", tenantId: TENANT, name: "context7", slug: "context7" },
    ])
    setRows("mcp_tool", [
      { id: "tool-1", tenantId: TENANT, mcpServerId: "srv-1", removedAt: null },
      { id: "tool-2", tenantId: TENANT, mcpServerId: "srv-1", removedAt: null },
    ])
    const res = await GET({ request: makeRequest("GET") } as never)
    const body = (await res.json()) as { data: Array<Record<string, unknown>> }
    expect(body.data.find((row) => row.id === "srv-1")?.toolCount).toBe(2)
    expect(body.data.find((row) => row.id === "srv-2")?.toolCount).toBe(0)
  })

  test("a removed tool is not counted, so a stale catalogue never looks discovered", async () => {
    setRows("mcp_server", [{ id: "srv-1", tenantId: TENANT, name: "github", slug: "github" }])
    setRows("mcp_tool", [
      { id: "tool-1", tenantId: TENANT, mcpServerId: "srv-1", removedAt: new Date("2026-01-01T00:00:00.000Z") },
    ])
    const res = await GET({ request: makeRequest("GET") } as never)
    const body = (await res.json()) as { data: Array<Record<string, unknown>> }
    expect(body.data[0]?.toolCount).toBe(0)
  })

  test("the tool count is read under the caller's tenant, never a supplied one", () => {
    const source = readFileSync(join((import.meta as ImportMeta & { dir: string }).dir, "+server.ts"), "utf8")
    const query = /mcpToolTable\)([\s\S]*?)\n\n/.exec(source)?.[0] ?? ""
    expect(query).toContain("eq(mcpToolTable.tenantId, auth.tenantId)")
    expect(source).not.toMatch(/tenantId:\s*body\./)
  })
})
