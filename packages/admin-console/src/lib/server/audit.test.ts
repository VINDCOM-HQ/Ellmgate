import { test, expect, describe, mock, beforeEach } from "bun:test"
import { bindRequestClientAddress } from "#lib/server/client-address.ts"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const USER_UUID = "d0000000-0000-1000-8000-000000000004"
const IDP_SUBJECT = "local:admin@example.com"
const OWNER_UUID = "d0000000-0000-1000-8000-00000000000f"
const OWNER_SUBJECT = "local:owner@example.com"
const SYSTEM_ACTOR = "00000000-0000-0000-0000-000000000000"
const SESSION_COOKIE = "__session=s3cr3t-session-identifier-value"
const BEARER_TOKEN = "eyJhbGciOiJSUzI1NiJ9.super-secret-bearer-payload.sig"
const CSRF_TOKEN = "csrf-3f9a1c2b4d5e6f70"

let tenantRows: Array<{ id: string }> = []
let insertFailure: Error | null = null
const inserts: Array<Record<string, unknown>> = []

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
        orderBy() {
          return builder
        },
        async limit() {
          return tenantRows
        },
      }
      return builder
    },
    insert() {
      return {
        async values(row: Record<string, unknown>) {
          if (insertFailure) throw insertFailure
          inserts.push(row)
        },
      }
    },
  }
}

mock.module("#db", () => ({ db: () => makeDb() }))
const directory: ReadonlyMap<string, string> = new Map([
  [`idp:${OWNER_SUBJECT}`, OWNER_UUID],
  [`console:${OWNER_UUID}`, OWNER_UUID],
  [`console:${USER_UUID}`, USER_UUID],
])
mock.module("./agent-caller", () => ({
  findAgentCallerUser: async (tenantId: string, subject: string, space: string | undefined) => {
    const id = tenantId === TENANT ? directory.get(`${space}:${subject}`) : undefined
    return id ? { id, email: "owner@example.com", displayName: "Owner", suspendedAt: null } : undefined
  },
}))
const signingKeyState: { key: string | null } = { key: "unit-audit-key" }
mock.module("./signing-secret", () => ({
  loadAuditSigningKey: async () => signingKeyState.key,
}))

let sampleOutcome: { record: boolean; attempts: number } | Error = new Error("sampling unavailable")
const sampledCalls: Array<Record<string, unknown>> = []
mock.module("./audit-auth-failure-sampling", () => ({
  recordUnauthenticatedFailure: async (input: Record<string, unknown>) => {
    sampledCalls.push(input)
    if (sampleOutcome instanceof Error) throw sampleOutcome
    return sampleOutcome
  },
}))

const { auditLogAccessDenial, auditLog, auditLogOwnerBreakGlass } = await import("./audit")
const { AuditSigningKeyUnavailable, AuditWriteFailed, clearAuditSigningKeyCache } = await import("./audit-signing")
const { auditSignatureContent } = await import("@vindcom/platform-core/security/audit-integrity")
const { ConfigIntegrity } = await import("@vindcom/platform-core/security/config-integrity")

function makeRequest(options?: { method?: string; path?: string; credentials?: boolean }): Request {
  const headers = new Headers()
  if (options?.credentials) {
    headers.set("Cookie", SESSION_COOKIE)
    headers.set("Authorization", `Bearer ${BEARER_TOKEN}`)
    headers.set("x-csrf-token", CSRF_TOKEN)
  }
  const request = new Request(
    `https://console.example${options?.path ?? "/api/v1/models"}?apiKey=sk-should-never-be-logged`,
    { method: options?.method ?? "POST", headers },
  )
  bindRequestClientAddress(request, "203.0.113.10")
  return request
}

describe("auditLogAccessDenial", () => {
  beforeEach(() => {
    inserts.length = 0
    insertFailure = null
    tenantRows = [{ id: TENANT }]
    sampleOutcome = new Error("sampling unavailable")
    sampledCalls.length = 0
    signingKeyState.key = "unit-audit-key"
    clearAuditSigningKeyCache()
  })

  test("writes no row when the deployment has no tenant provisioned yet", async () => {
    tenantRows = []
    await auditLogAccessDenial({ request: makeRequest(), status: 401 })
    expect(inserts.length).toBe(0)
  })

  test("signs every denial row", async () => {
    await auditLogAccessDenial({ request: makeRequest(), status: 403 })
    expect(typeof inserts[0]!.signature).toBe("string")
    expect(typeof inserts[0]!.signedAt).toBe("string")
  })

  test("writes no unsigned denial row when the signing key is unavailable", async () => {
    signingKeyState.key = null
    await expect(auditLogAccessDenial({ request: makeRequest(), status: 403 })).resolves.toBeUndefined()
    expect(inserts.length).toBe(0)
  })

  test("records exactly one authentication-failure row when no actor resolved", async () => {
    await auditLogAccessDenial({ request: makeRequest(), status: 401 })

    expect(inserts.length).toBe(1)
    const row = inserts[0]!
    expect(row.action).toBe("auth_failure")
    expect(row.resource).toBe("api_access")
    expect(row.tenantId).toBe(TENANT)
    expect(row.actorId).toBe(SYSTEM_ACTOR)
    expect(row.actorEmail).toBeUndefined()
    expect(row.ipAddress).toBe("203.0.113.10")

    const details = row.details as Record<string, unknown>
    expect(details.method).toBe("POST")
    expect(details.path).toBe("/api/v1/models")
    expect(details.status).toBe(401)
    expect(details.outcome).toBe("denied")
    expect(details.requiredPermission).toBeUndefined()
  })

  test("records exactly one authorisation-failure row naming the actor and the required role", async () => {
    await auditLogAccessDenial({
      request: makeRequest({ method: "DELETE", path: "/api/v1/roles/abc" }),
      status: 403,
      auth: { tenantId: TENANT, userId: USER_UUID, subjectSpace: "console", email: "denied@example.com" },
      requiredPermission: "admin",
    })

    expect(inserts.length).toBe(1)
    const row = inserts[0]!
    expect(row.action).toBe("access_denied")
    expect(row.resource).toBe("api_access")
    expect(row.tenantId).toBe(TENANT)
    expect(row.actorId).toBe(USER_UUID)
    expect(row.actorEmail).toBe("denied@example.com")

    const details = row.details as Record<string, unknown>
    expect(details.method).toBe("DELETE")
    expect(details.path).toBe("/api/v1/roles/abc")
    expect(details.status).toBe(403)
    expect(details.requiredPermission).toBe("admin")
  })

  test("records the system actor, not the tenant id, when the subject has no user row, keeping the subject", async () => {
    await auditLogAccessDenial({
      request: makeRequest(),
      status: 403,
      auth: { tenantId: TENANT, userId: IDP_SUBJECT, subjectSpace: "idp", email: "admin@example.com" },
      requiredPermission: "admin",
    })

    const row = inserts[0]!
    expect(row.actorId).toBe(SYSTEM_ACTOR)
    expect((row.details as Record<string, unknown>).subject).toBe(IDP_SUBJECT)
  })

  test("names the owner's user id on a denial of the owner's session", async () => {
    await auditLogAccessDenial({
      request: makeRequest(),
      status: 403,
      auth: { tenantId: TENANT, userId: OWNER_SUBJECT, subjectSpace: "idp", email: "owner@example.com" },
      requiredPermission: "admin",
    })

    expect(inserts[0]!.actorId).toBe(OWNER_UUID)
  })

  test("never names another user on a denial of an IdP subject that equals that user's console id", async () => {
    await auditLogAccessDenial({
      request: makeRequest(),
      status: 403,
      auth: { tenantId: TENANT, userId: OWNER_UUID, subjectSpace: "idp", email: "other@example.com" },
      requiredPermission: "admin",
    })

    expect(inserts[0]!.actorId).toBe(SYSTEM_ACTOR)
    expect((inserts[0]!.details as Record<string, unknown>).subject).toBe(OWNER_UUID)
  })

  test("never records credential material from the denied request", async () => {
    await auditLogAccessDenial({
      request: makeRequest({ credentials: true }),
      status: 401,
    })

    expect(inserts.length).toBe(1)
    const serialized = JSON.stringify(inserts[0])
    expect(serialized).not.toContain(BEARER_TOKEN)
    expect(serialized).not.toContain("s3cr3t-session-identifier-value")
    expect(serialized).not.toContain(CSRF_TOKEN)
    expect(serialized).not.toContain("Bearer")
    expect(serialized).not.toContain("sk-should-never-be-logged")
    expect(serialized).not.toContain("apiKey")
  })

  test("uses the tenant from the resolved context without consulting the deployment fallback", async () => {
    const foreignTenant = "b0000000-0000-1000-8000-000000000002"
    tenantRows = []
    await auditLogAccessDenial({
      request: makeRequest(),
      status: 403,
      auth: { tenantId: foreignTenant, userId: USER_UUID, subjectSpace: "console", email: "u@example.com" },
      requiredPermission: "admin",
    })

    expect(inserts.length).toBe(1)
    expect(inserts[0]!.tenantId).toBe(foreignTenant)
  })

  test("ignores statuses that are not access-control failures", async () => {
    await auditLogAccessDenial({ request: makeRequest(), status: 500 })
    await auditLogAccessDenial({ request: makeRequest(), status: 404 })
    expect(inserts.length).toBe(0)
  })

  test("swallows a failing audit write so the denial can still stand", async () => {
    insertFailure = new Error("audit trail unavailable")
    await expect(auditLogAccessDenial({ request: makeRequest(), status: 403 })).resolves.toBeUndefined()
    expect(inserts.length).toBe(0)
  })

  test("records one row per failure so repeated probing is visible in the trail", async () => {
    await auditLogAccessDenial({ request: makeRequest({ path: "/api/v1/roles" }), status: 403 })
    await auditLogAccessDenial({ request: makeRequest({ path: "/api/v1/users" }), status: 403 })
    await auditLogAccessDenial({ request: makeRequest({ path: "/api/v1/models" }), status: 403 })

    expect(inserts.length).toBe(3)
    expect(inserts.map((row) => (row.details as Record<string, unknown>).path)).toEqual([
      "/api/v1/roles",
      "/api/v1/users",
      "/api/v1/models",
    ])
  })

  test("suppresses an unauthenticated 401 row once the sampling window is saturated", async () => {
    sampleOutcome = { record: false, attempts: 6 }
    await auditLogAccessDenial({ request: makeRequest({ path: "/api/v1/models" }), status: 401 })
    expect(inserts.length).toBe(0)
    expect(sampledCalls[0]).toEqual({ tenantId: TENANT, ip: "203.0.113.10", pathname: "/api/v1/models" })
  })

  test("still writes the sampled unauthenticated 401 rows inside the window", async () => {
    sampleOutcome = { record: true, attempts: 2 }
    await auditLogAccessDenial({ request: makeRequest(), status: 401 })
    expect(inserts.length).toBe(1)
  })

  test("never samples authenticated denials", async () => {
    sampleOutcome = { record: false, attempts: 99 }
    await auditLogAccessDenial({
      request: makeRequest(),
      status: 403,
      auth: { tenantId: TENANT, userId: USER_UUID, subjectSpace: "console", email: "user@example.com" },
    })
    expect(inserts.length).toBe(1)
    expect(sampledCalls.length).toBe(0)
  })
})

describe("auditLog attribution and signing", () => {
  const ADMIN = {
    tenantId: TENANT,
    userId: USER_UUID,
    subjectSpace: "console" as const,
    email: "admin@example.com",
    roles: [],
    session: null,
  }
  const RESOURCE_ID = "e0000000-0000-1000-8000-000000000005"
  const SIGNED_TENANT = "a0000000-0000-1000-8000-0000000000aa"

  beforeEach(() => {
    inserts.length = 0
    insertFailure = null
    signingKeyState.key = "unit-audit-key"
    clearAuditSigningKeyCache()
  })

  test("names the owner's user id, not the tenant id, for the owner's browser session", async () => {
    await auditLog(
      { ...ADMIN, userId: OWNER_SUBJECT, subjectSpace: "idp", email: "owner@example.com" },
      makeRequest(),
      200,
    )
    const row = inserts[0]!
    expect(row.actorId).toBe(OWNER_UUID)
    expect(row.actorId).not.toBe(TENANT)
    expect((row.details as Record<string, unknown>).subject).toBe(OWNER_SUBJECT)
  })

  test("names the owner's user id for an app-token caller whose subject is the user id", async () => {
    await auditLog({ ...ADMIN, userId: OWNER_UUID, roleSubjectId: OWNER_SUBJECT }, makeRequest(), 200)
    const row = inserts[0]!
    expect(row.actorId).toBe(OWNER_UUID)
    expect((row.details as Record<string, unknown>).subject).toBeUndefined()
  })

  test("names a non-owner's user id", async () => {
    await auditLog(ADMIN, makeRequest(), 200)
    expect(inserts[0]!.actorId).toBe(USER_UUID)
  })

  test("refuses to write an unsigned record and reports the failure to the caller", async () => {
    signingKeyState.key = null
    await expect(auditLog(ADMIN, makeRequest(), 200)).rejects.toBeInstanceOf(AuditSigningKeyUnavailable)
    expect(inserts.length).toBe(0)
  })

  test("reports a failed insert to the caller instead of letting the action succeed", async () => {
    insertFailure = new Error("audit trail unavailable")
    await expect(auditLog(ADMIN, makeRequest(), 200)).rejects.toBeInstanceOf(AuditWriteFailed)
  })

  test("fails a break-glass sign-in whose audit record cannot be written", async () => {
    insertFailure = new Error("audit trail unavailable")
    await expect(
      auditLogOwnerBreakGlass({ tenantId: TENANT, actorId: USER_UUID, email: "o@example.com", ip: "203.0.113.10" }),
    ).rejects.toBeInstanceOf(AuditWriteFailed)
  })

  test("derives the resource from the route instead of the second to last path segment", async () => {
    await auditLog(ADMIN, makeRequest({ path: `/api/v1/agents/${RESOURCE_ID}/revoke` }), 200)
    expect(inserts[0]).toMatchObject({ resource: "agents.revoke", resourceId: RESOURCE_ID, action: "create" })
  })

  test("derives the target from the routing pathname, not the raw percent-encoded one", async () => {
    const encodedId = RESOURCE_ID.replace(/^e/, "%65")
    await auditLog(ADMIN, makeRequest({ path: `/api/v1/agents/${encodedId}/revoke` }), 200)
    expect(inserts[0]).toMatchObject({ resource: "agents.revoke", resourceId: RESOURCE_ID })
    expect((inserts[0]?.details as { path?: string }).path).toBe(`/api/v1/agents/${RESOURCE_ID}/revoke`)
  })

  test("names a collection POST after the collection, not the API version", async () => {
    await auditLog(ADMIN, makeRequest({ path: "/api/v1/models" }), 201)
    expect(inserts[0]).toMatchObject({ resource: "models" })
    expect(inserts[0]?.resourceId).toBeUndefined()
  })

  test("prefers the explicit resource and id passed by the caller", async () => {
    await auditLog(ADMIN, makeRequest({ path: `/api/v1/users/${RESOURCE_ID}/roles` }), 200, {
      resource: "user_role",
      resourceId: RESOURCE_ID,
      action: "assign",
    })
    expect(inserts[0]).toMatchObject({ resource: "user_role", resourceId: RESOURCE_ID, action: "assign" })
  })

  test("drops a non-uuid resource id instead of failing the insert", async () => {
    await auditLog(ADMIN, makeRequest({ path: "/api/v1/skills/web-search" }), 200, { resourceId: "web-search" })
    expect(inserts[0]?.resourceId).toBeUndefined()
  })

  test("stores a verifiable signature and its signed timestamp outside details", async () => {
    await auditLog(
      { ...ADMIN, tenantId: SIGNED_TENANT },
      makeRequest({ path: "/api/v1/branding", method: "PUT" }),
      200,
      {
        resource: "branding",
        details: { after: { appName: "Acme" } },
      },
    )
    const row = inserts[0] as Record<string, unknown> & { details: Record<string, unknown> }
    expect(row.details._signature).toBeUndefined()
    expect(typeof row.signedAt).toBe("string")
    const content = auditSignatureContent({
      tenantId: SIGNED_TENANT,
      actorId: USER_UUID,
      action: "update",
      resource: "branding",
      resourceId: null,
      details: JSON.parse(JSON.stringify(row.details)),
      ipAddress: "203.0.113.10",
      signedAt: row.signedAt as string,
    })
    expect(await ConfigIntegrity.verify(content, row.signature as string, "unit-audit-key")).toBe(true)
  })

  test("never writes request credentials into the row", async () => {
    await auditLog(
      ADMIN,
      makeRequest({ credentials: true, method: "DELETE", path: `/api/v1/models/${RESOURCE_ID}` }),
      200,
    )
    const serialised = JSON.stringify(inserts)
    expect(serialised).not.toContain(BEARER_TOKEN)
    expect(serialised).not.toContain(CSRF_TOKEN)
    expect(serialised).not.toContain("s3cr3t-session-identifier-value")
    expect(serialised).not.toContain("sk-should-never-be-logged")
  })
})
