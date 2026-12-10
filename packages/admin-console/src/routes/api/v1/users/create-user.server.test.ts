import { errorResponse as houseErrorResponse } from "@vindcom/platform-core/http/error-body"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import { describe, it, expect, mock, beforeEach } from "bun:test"
import { z } from "zod"

class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message)
  }
}

let authMode: "local" | "oidc"
let requireRoleResult: { tenantId: string; userId: string; email: string } | null
let requireRoleError: ApiError | null
let createUserCalls: Array<{ email: string; password: string; tenantId: string }>
let auditCalls: Array<{ status: number; options: Record<string, unknown> | undefined }>

mock.module("#lib/server/auth-mode.ts", () => ({
  resolveAuthMode: () => authMode,
}))

import * as actualApiUtils from "#lib/server/api-utils.ts"
import { mockAuditSigningKey } from "#lib/server/audit-signing.test-support.ts"

mockAuditSigningKey()
mock.module("#lib/server/api-utils.ts", () => ({
  ...actualApiUtils,
  apiErrorResponse: houseErrorResponse,
  ApiError,
  handleError: (e: unknown) => {
    const status = e instanceof ApiError ? e.status : 500
    const message = status === 500 ? "Internal server error" : e instanceof Error ? e.message : "error"
    const code = e instanceof ApiError ? e.code : undefined
    return new Response(JSON.stringify({ error: { message, code } }), { status })
  },
  parseBody: async (
    request: Request,
    schema: {
      safeParse: (v: unknown) => {
        success: boolean
        data?: unknown
        error?: { issues: Array<{ path: string[]; message: string }> }
      }
    },
  ) => {
    const raw = await request.json().catch(() => ({}))
    const result = schema.safeParse(raw)
    if (!result.success) throw new ApiError(400, "invalid body")
    return result.data
  },
}))

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => {
    throw new ApiError(401, "unauthorized")
  },
  requireRole: async () => {
    if (requireRoleError) throw requireRoleError
    return requireRoleResult
  },
  auditAuthEvent: async () => undefined,
}))

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, status: number, options?: Record<string, unknown>) => {
    auditCalls.push({ status, options })
  },
}))

mock.module("#lib/server/local-auth.ts", () => ({
  LocalAuth: { MIN_PASSWORD_LENGTH: 12, MAX_PASSWORD_LENGTH: 128, newPasswordSchema: z.string().min(12).max(128) },
}))

mock.module("#lib/server/local-admin.ts", () => ({
  LocalAdmin: {
    createUser: async (input: { email: string; password: string; tenantId: string }) => {
      createUserCalls.push(input)
      return { userUuid: "33333333-3333-3333-3333-333333333333", email: input.email }
    },
  },
}))

mock.module("#lib/server/department-utils.ts", () => ({
  listCurrentPrimaryDepartmentsForTenant: async () => [],
}))

mock.module("#lib/server/integration-service-user.ts", () => ({
  isIntegrationServiceUser: () => false,
}))

mock.module("#lib/server/department-auth.ts", () => ({
  requireAnyPermission: async () => {
    throw new ApiError(401, "unauthorized")
  },
  getMergedPermissionFlags: async () => ({}),
}))

mock.module("#lib/server/user-public-columns.ts", () => ({ userPublicColumns: {} }))

mock.module("#lib/server/user-directory-scope.ts", () => ({
  resolveUserDirectoryUserIds: async () => null,
  isVisibleInDirectory: () => true,
}))

mock.module("#schema", () => ({
  userTable: {},
  integrationAccessKeyTable: {},
  auditTrailTable: {},
}))

const databaseMock = {
  db: () => ({}),
}

mock.module("#db", () => ({
  ...databaseMock,
  withTenantDbTransaction: async (
    tenantId: string,
    callback: (tx: ReturnType<typeof databaseMock.db>) => Promise<unknown>,
  ) => {
    expect(tenantId).toBeTruthy()
    return callback(databaseMock.db())
  },
}))

const { POST } = await import("./+server")
const { createMemoryDedupeStore, useDedupeStore } = await import("#lib/server/operational-log-idempotency.ts")

function createRequest(body: unknown, idempotencyKey?: string): Request {
  return new Request("https://console.test/api/v1/users", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
    },
    body: JSON.stringify(body),
  })
}

async function invoke(request: Request) {
  return (POST as unknown as (args: { request: Request }) => Promise<Response>)({ request })
}

describe("POST /api/v1/users — create local member", () => {
  beforeEach(() => {
    authMode = "local"
    requireRoleResult = { tenantId: "tenant-1", userId: "owner-uuid", email: "owner@local.test" }
    requireRoleError = null
    createUserCalls = []
    auditCalls = []
    useDedupeStore(createMemoryDedupeStore())
  })

  it("rejects a caller lacking the admin permission with 403", async () => {
    requireRoleError = new ApiError(403, "Insufficient permissions: admin role required")
    const res = await invoke(createRequest({ email: "member@local.test", password: "temporary-passphrase-99" }))
    expect(res.status).toBe(403)
    expect(createUserCalls).toHaveLength(0)
  })

  it("rejects create-user in SSO/enterprise mode with 403 local_accounts_disabled", async () => {
    authMode = "oidc"
    const res = await invoke(createRequest({ email: "member@local.test", password: "temporary-passphrase-99" }))
    expect(res.status).toBe(403)
    expect(((await res.json()) as { error: { code?: string } }).error.code).toBe("local_accounts_disabled")
    expect(createUserCalls).toHaveLength(0)
  })

  it("rejects an unknown body field with 400", async () => {
    const res = await invoke(
      createRequest({ email: "member@local.test", password: "temporary-passphrase-99", role: "admin" }),
    )
    expect(res.status).toBe(400)
    expect(createUserCalls).toHaveLength(0)
  })

  it("replays a create with the same Idempotency-Key as 200 without creating twice", async () => {
    const key = Bun.randomUUIDv7()
    const body = { email: "member@local.test", password: "temporary-passphrase-99" }
    const first = await invoke(createRequest(body, key))
    expect(first.status).toBe(201)
    const replay = await invoke(createRequest(body, key))
    expect(replay.status).toBe(200)
    expect(replay.headers.get("location")).toBe("/api/v1/users/33333333-3333-3333-3333-333333333333")
    expect(((await replay.json()) as { data: { id: string } }).data.id).toBe("33333333-3333-3333-3333-333333333333")
    expect(createUserCalls).toHaveLength(1)
  })

  it("refuses the same Idempotency-Key with a different body as 409", async () => {
    const key = Bun.randomUUIDv7()
    await invoke(createRequest({ email: "member@local.test", password: "temporary-passphrase-99" }, key))
    const res = await invoke(createRequest({ email: "other@local.test", password: "temporary-passphrase-99" }, key))
    expect(res.status).toBe(409)
    expect(createUserCalls).toHaveLength(1)
  })

  it("creates the member in the owner's tenant and audits the action", async () => {
    const res = await invoke(createRequest({ email: "member@local.test", password: "temporary-passphrase-99" }))
    expect(res.status).toBe(201)
    expect(res.headers.get("location")).toBe("/api/v1/users/33333333-3333-3333-3333-333333333333")
    const body = await res.json()
    expect(body.data.email).toBe("member@local.test")
    expect(body.data.id).toBe("33333333-3333-3333-3333-333333333333")
    expect(createUserCalls).toHaveLength(1)
    expect(createUserCalls[0]?.tenantId).toBe("tenant-1")
    expect(auditCalls).toEqual([
      {
        status: 201,
        options: {
          action: "create",
          resource: "user",
          resourceId: "33333333-3333-3333-3333-333333333333",
          forceLog: true,
          details: { change: { v: 1, fields: ["email", "password"], masked: ["email", "password"] } },
        },
      },
    ])
  })


  it("never echoes the temporary password in the response", async () => {
    const secret = "super-secret-temp-pass-9"
    const res = await invoke(createRequest({ email: "member@local.test", password: secret }))
    const text = await res.text()
    expect(text).not.toContain(secret)
  })
})

describe("/api/v1/users CSRF guard", () => {
  it("requires a CSRF token for POST", () => {
    expect(requiresCsrfCheck("/api/v1/users", "POST")).toBe(true)
  })
})
