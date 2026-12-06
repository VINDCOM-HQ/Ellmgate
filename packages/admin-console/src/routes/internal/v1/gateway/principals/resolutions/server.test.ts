import { errorResponse as houseErrorResponse } from "@vindcom/platform-core/http/error-body"
import { describe, expect, it, mock, beforeEach } from "bun:test"

class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message)
  }
}

const SERVICE_TOKEN = "gateway-service-token-0123456789abcdef"
const TENANT_DIRECTORY_ID = "72f988bf-86f1-41af-91ab-2d7cd011db47"
const TENANT_ROW_ID = "11111111-1111-4111-8111-111111111111"
const FOREIGN_TENANT_DIRECTORY_ID = "00000000-0000-4000-8000-0000000000ff"
const VICTIM_DB_ID = "d0ae6ba9-e6a6-4d9a-a3f0-f920219be2cd"
const RESOLVED_DB_ID = "0f7c2b18-6a5d-4e39-9c81-4d3b5a6e7f20"
const OKTA_ISSUER = "https://example.okta.com/oauth2/default"
const OKTA_SUB = "00u1a2b3c4d5e6f7g8h9"
const LOCAL_ISSUER = "https://console.example.internal"

interface ResolveCall {
  issuer: string
  tenantId: string
  subject: string
  allowJitProvisioning: boolean
}

const resolveCalls: ResolveCall[] = []
const tenantResolveCalls: string[] = []
const auditCalls: { status: number; details?: Record<string, unknown> }[] = []
let resolveOutcome: unknown = {
  tenantId: TENANT_ROW_ID,
  userId: RESOLVED_DB_ID,
  enabled: true,
  lookup: "idp_subject",
  provisioned: false,
}
let tenantOutcome: unknown = TENANT_ROW_ID

mock.module("#lib/server/api-utils.ts", () => ({
  apiErrorResponse: houseErrorResponse,
  ApiError,
  parseBody: async (request: Request, schema: { safeParse: (raw: unknown) => unknown }) => {
    const text = await request.text()
    const raw = text.trim() === "" ? {} : JSON.parse(text)
    const result = schema.safeParse(raw) as { success: boolean; data?: unknown }
    if (!result.success) throw new ApiError(400, "invalid body")
    return result.data
  },
  parseInput: (schema: { safeParse: (raw: unknown) => unknown }, raw: unknown) => {
    const result = schema.safeParse(raw) as { success: boolean; data?: unknown }
    if (!result.success) throw new ApiError(400, "invalid input")
    return result.data
  },
  handleError: (e: unknown) => {
    const status = e instanceof ApiError ? e.status : 500
    const message = status === 500 ? "Internal server error" : e instanceof Error ? e.message : "error"
    return new Response(JSON.stringify({ error: message }), {
      status,
      headers: { "content-type": "application/json" },
    })
  },
}))

mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: (request: Request) => {
    const header = request.headers.get("authorization") ?? ""
    const match = /^Bearer\s+(.+)$/i.exec(header)
    if (!match) throw new ApiError(401, "unauthorized")
    if (match[1] !== SERVICE_TOKEN) throw new ApiError(401, "unauthorized")
  },
}))

mock.module("#lib/server/gateway-tenant.ts", () => ({
  resolveDeploymentTenantFromDirectory: async (directoryId: string) => {
    tenantResolveCalls.push(`directory:${directoryId}`)
    if (tenantOutcome instanceof Error) throw tenantOutcome
    return tenantOutcome as string
  },
  assertDeploymentTenant: async (tenantId: string) => {
    tenantResolveCalls.push(`tenant:${tenantId}`)
    if (tenantId !== TENANT_ROW_ID)
      throw new ApiError(403, "This directory belongs to another deployment", "foreign_deployment_tenant")
    return TENANT_ROW_ID
  },
}))

mock.module("#lib/server/gateway-principal.ts", () => ({
  LOOKUP_BY_PRIMARY_KEY: "primary_key",
  LOOKUP_BY_IDP_SUBJECT: "idp_subject",
  isLocalIssuer: (issuer: string, config: { localIssuer: string }) => issuer === config.localIssuer,
  resolvePrincipalForGateway: async (input: ResolveCall) => {
    resolveCalls.push(input)
    if (resolveOutcome instanceof Error) throw resolveOutcome
    return resolveOutcome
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

mock.module("#runtime-env", () => ({
  env: () => ({
    ADMIN_CONSOLE_URL: LOCAL_ISSUER,
    GATEWAY_JIT_USER_PROVISIONING: undefined,
  }),
}))

const { POST } = await import("./+server")

function request(body: unknown, token: string | null = SERVICE_TOKEN): Request {
  const headers: Record<string, string> = { "content-type": "application/json" }
  if (token) headers.authorization = `Bearer ${token}`
  return new Request("https://console.example.internal/internal/v1/gateway/principals/resolutions", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  })
}

function validBody(overrides: Record<string, unknown> = {}) {
  return {
    issuer: OKTA_ISSUER,
    tenantDirectoryId: TENANT_DIRECTORY_ID,
    subject: OKTA_SUB,
    email: "person@example.com",
    displayName: "A Person",
    groups: ["engineering"],
    ...overrides,
  }
}

async function call(body: unknown, token: string | null = SERVICE_TOKEN) {
  const response = await POST({ request: request(body, token) } as never)
  const reply = await response.clone().json()
  const payload = reply.data ?? reply
  return { response, payload }
}

describe("POST /internal/v1/gateway/principals/resolutions", () => {
  beforeEach(() => {
    resolveCalls.length = 0
    tenantResolveCalls.length = 0
    auditCalls.length = 0
    tenantOutcome = TENANT_ROW_ID
    resolveOutcome = {
      tenantId: TENANT_ROW_ID,
      userId: RESOLVED_DB_ID,
      enabled: true,
      lookup: "idp_subject",
      provisioned: false,
    }
  })

  it("returns the resolved principal, never the submitted subject", async () => {
    const { response, payload } = await call(validBody({ subject: VICTIM_DB_ID }))

    expect(response.status).toBe(200)
    expect(payload.userId).toBe(RESOLVED_DB_ID)
    expect(payload.userId).not.toBe(VICTIM_DB_ID)
    expect(payload.tenantId).toBe(TENANT_ROW_ID)
    expect(payload.enabled).toBe(true)
  })

  it("passes the verified issuer straight through to the resolver", async () => {
    await call(validBody())
    expect(resolveCalls[0]?.issuer).toBe(OKTA_ISSUER)
    expect(resolveCalls[0]?.subject).toBe(OKTA_SUB)
    expect(resolveCalls[0]?.tenantId).toBe(TENANT_ROW_ID)
  })

  it("resolves the tenant through the directory id, never trusting a supplied row id", async () => {
    await call(validBody())
    expect(tenantResolveCalls).toEqual([`directory:${TENANT_DIRECTORY_ID}`])
  })

  it("maps a console-issued token's tenant claim only to the deployment tenant id", async () => {
    await call(validBody({ issuer: LOCAL_ISSUER, tenantDirectoryId: TENANT_ROW_ID }))
    expect(tenantResolveCalls).toEqual([`tenant:${TENANT_ROW_ID}`])
    expect(resolveCalls[0]?.tenantId).toBe(TENANT_ROW_ID)
  })

  it("refuses a console-issued token whose tenant claim is an IdP directory id", async () => {
    const { response } = await call(validBody({ issuer: LOCAL_ISSUER, tenantDirectoryId: TENANT_DIRECTORY_ID }))
    expect(response.status).toBe(403)
    expect(resolveCalls).toHaveLength(0)
  })

  it("rejects a request with no service token", async () => {
    const { response } = await call(validBody(), null)
    expect(response.status).toBe(401)
  })

  it("rejects a request with the wrong service token", async () => {
    const { response } = await call(validBody(), "not-the-service-token")
    expect(response.status).toBe(401)
    expect(resolveCalls).toHaveLength(0)
  })

  it("returns 403 for a disabled user", async () => {
    resolveOutcome = new ApiError(403, "This user account is disabled", "user_disabled")
    const { response } = await call(validBody())
    expect(response.status).toBe(403)
  })

  it("returns 404 for an unknown subject", async () => {
    resolveOutcome = new ApiError(404, "user not found")
    const { response } = await call(validBody())
    expect(response.status).toBe(404)
  })

  it("returns 409 when provisioning collides rather than swallowing the failure", async () => {
    resolveOutcome = new ApiError(409, "user could not be provisioned")
    const { response } = await call(validBody())
    expect(response.status).toBe(409)
  })

  it("never returns a fabricated principal when resolution fails", async () => {
    resolveOutcome = new ApiError(404, "user not found")
    const { payload } = await call(validBody())
    expect(payload.userId).toBeUndefined()
    expect(payload.tenantId).toBeUndefined()
  })

  it("refuses a body missing the issuer", async () => {
    const body = validBody()
    delete (body as Record<string, unknown>).issuer
    const { response } = await call(body)
    expect(response.status).toBe(400)
    expect(resolveCalls).toHaveLength(0)
  })

  it("refuses a body missing the subject", async () => {
    const body = validBody()
    delete (body as Record<string, unknown>).subject
    const { response } = await call(body)
    expect(response.status).toBe(400)
  })

  it("refuses a non-UUID tenant directory id", async () => {
    const { response } = await call(validBody({ tenantDirectoryId: "my-realm" }))
    expect(response.status).toBe(400)
    expect(tenantResolveCalls).toHaveLength(0)
  })

  it("accepts the 2048 groups of up to 512 characters a large IdP sends", async () => {
    const groups = Array.from({ length: 2048 }, (_v, i) => `${i}-`.padEnd(512, "g"))
    const { response } = await call(validBody({ groups }))
    expect(response.status).toBe(200)
    expect(resolveCalls).toHaveLength(1)
  })

  it("refuses more than 2048 groups or a group over 512 characters", async () => {
    const tooMany = Array.from({ length: 2049 }, (_v, i) => `group-${i}`)
    expect((await call(validBody({ groups: tooMany }))).response.status).toBe(400)
    expect((await call(validBody({ groups: ["g".repeat(513)] }))).response.status).toBe(400)
    expect(resolveCalls).toHaveLength(0)
  })

  it("refuses a subject carrying a null byte", async () => {
    const { response } = await call(validBody({ subject: "00u\u0000injected" }))
    expect(response.status).toBe(400)
    expect(resolveCalls).toHaveLength(0)
  })

  it("carries a foreign tenant directory id to the tenant resolver rather than the configured one", async () => {
    tenantOutcome = new ApiError(404, "tenant not found")
    const { response } = await call(validBody({ tenantDirectoryId: FOREIGN_TENANT_DIRECTORY_ID }))
    expect(response.status).toBe(404)
    expect(tenantResolveCalls).toEqual([`directory:${FOREIGN_TENANT_DIRECTORY_ID}`])
    expect(resolveCalls).toHaveLength(0)
  })

  it("emits an audit event when a user is provisioned just in time", async () => {
    resolveOutcome = {
      tenantId: TENANT_ROW_ID,
      userId: RESOLVED_DB_ID,
      enabled: true,
      lookup: "idp_subject",
      provisioned: true,
    }
    await call(validBody())
    expect(auditCalls).toHaveLength(1)
    expect(auditCalls[0]?.details?.provisioned).toBe(true)
  })

  it("does not audit an ordinary resolution of an existing user", async () => {
    await call(validBody())
    expect(auditCalls).toHaveLength(0)
  })

  it("marks the response uncacheable", async () => {
    const { response } = await call(validBody())
    expect(response.headers.get("cache-control")).toBe("no-store")
  })

  it("never echoes the submitted subject back to the caller", async () => {
    const { response } = await call(validBody())
    const text = await response.text()
    expect(text).not.toContain(OKTA_SUB)
  })
})
