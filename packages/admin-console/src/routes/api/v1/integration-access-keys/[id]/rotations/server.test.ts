import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import * as actualDb from "#db"
import { createMemoryDedupeStore, useDedupeStore } from "#lib/server/operational-log-idempotency.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const KEY = "b0000000-0000-1000-8000-000000000002"

let authError: ApiError | null = null
let rotateError: ApiError | null = null

const transaction = {
  transaction: async (fn: (savepoint: { execute: () => Promise<void> }) => Promise<unknown>) =>
    fn({ execute: async () => undefined }),
}
mock.module("#db", () => ({
  ...actualDb,
  withTenantDbTransaction: async (_tenantId: string, work: (tx: typeof transaction) => Promise<unknown>) =>
    work(transaction),
}))

mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => undefined,
  hasLicenseFeature: () => false,
}))

const mockRotateIntegrationKeyToken = mock(async () => {
  if (rotateError) throw rotateError
  return rotatedKey()
})

const rotatedKey = () => ({
  row: {
    id: KEY,
    tenantId: TENANT,
    actingUserId: "c0000000-0000-1000-8000-000000000003",
    assignedUserId: "c0000000-0000-1000-8000-000000000003",
    agentRegistrationId: null,
    label: "n8n",
    roleIds: ["d0000000-0000-1000-8000-000000000004"],
    allowedModelIds: [],
    expiresAt: null,
    revoked: false,
    ipAllowlist: [],
    rateLimitRpm: null,
    createdBy: "e0000000-0000-1000-8000-000000000005",
    createdByEmail: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-02T00:00:00.000Z"),
    rotatedAt: new Date("2026-01-03T00:00:00.000Z"),
    tokenHash: "a".repeat(64),
  },
  plaintextToken: "igk_new_secret",
})

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => {
    if (authError) throw authError
    return { tenantId: TENANT, userId: "admin", roles: ["admin"] }
  },
}))

const auditOptions: Array<Record<string, unknown> | undefined> = []
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, _status: number, options?: Record<string, unknown>) => {
    auditOptions.push(options)
  },
}))

mock.module("#lib/server/integration-access-key.ts", () => ({
  rotateIntegrationKeyToken: mockRotateIntegrationKeyToken,
  loadAssignedUserSummaries: async () => new Map(),
  enrichIntegrationKeyInfo: (row: Record<string, unknown>) => ({ ...row, tokenHash: undefined }),
}))

const { POST } = await import("./+server")

function rotate(body: unknown, options: { key?: string; id?: string } = {}): Promise<Response> {
  const id = options.id ?? KEY
  return POST({
    request: new Request(`http://localhost/api/v1/integration-access-keys/${id}/rotations`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(options.key ? { "Idempotency-Key": options.key } : {}),
      },
      body: JSON.stringify(body),
    }),
    params: { id },
  } as never)
}

describe("POST /api/v1/integration-access-keys/:id/rotations", () => {
  beforeEach(() => {
    mockRotateIntegrationKeyToken.mockClear()
    auditOptions.length = 0
    authError = null
    rotateError = null
    useDedupeStore(createMemoryDedupeStore())
  })

  it("refuses an unauthenticated caller with 401", async () => {
    authError = new ApiError(401, "Authentication required")
    expect((await rotate({})).status).toBe(401)
    expect(mockRotateIntegrationKeyToken).not.toHaveBeenCalled()
  })

  it("refuses a caller without the admin role with 403", async () => {
    authError = new ApiError(403, "Forbidden")
    expect((await rotate({})).status).toBe(403)
    expect(mockRotateIntegrationKeyToken).not.toHaveBeenCalled()
  })

  it("requires a CSRF token for browser sessions", () => {
    expect(requiresCsrfCheck(`/api/v1/integration-access-keys/${KEY}/rotations`, "POST")).toBe(true)
  })

  it("answers 404 for another tenant's key", async () => {
    rotateError = new ApiError(404, "Integration access key not found")
    expect((await rotate({})).status).toBe(404)
  })

  it("rejects a malformed id and an unknown field with 400", async () => {
    expect((await rotate({}, { id: "not-a-uuid" })).status).toBe(400)
    expect((await rotate({ overlapSeconds: 0, extra: true })).status).toBe(400)
    expect(mockRotateIntegrationKeyToken).not.toHaveBeenCalled()
  })

  it("replays the same Idempotency-Key as 200 without minting a second token", async () => {
    const key = Bun.randomUUIDv7()
    const first = await rotate({ overlapSeconds: 60 }, { key })
    expect(first.status).toBe(201)
    expect(((await first.json()) as { data: { plaintextToken?: string } }).data.plaintextToken).toBe("igk_new_secret")
    const replay = await rotate({ overlapSeconds: 60 }, { key })
    expect(replay.status).toBe(200)
    expect(replay.headers.get("location")).toBe(`/api/v1/integration-access-keys/${KEY}`)
    const body = (await replay.json()) as { data: { id: string; plaintextToken?: string } }
    expect(body.data.id).toBe(KEY)
    expect(body.data.plaintextToken).toBeUndefined()
    expect(mockRotateIntegrationKeyToken).toHaveBeenCalledTimes(1)
    expect(auditOptions).toHaveLength(1)
  })

  it("refuses the same Idempotency-Key with a different overlapSeconds as 409 idempotency_key_reused", async () => {
    const key = Bun.randomUUIDv7()
    await rotate({ overlapSeconds: 60 }, { key })
    const res = await rotate({ overlapSeconds: 120 }, { key })
    expect(res.status).toBe(409)
    expect(res.headers.get("x-ellmgate-error-code")).toBe("idempotency_key_reused")
    expect(mockRotateIntegrationKeyToken).toHaveBeenCalledTimes(1)
  })

  it("rotates in place and returns the new plaintext token once", async () => {
    const res = await POST({
      request: new Request(`http://localhost/api/v1/integration-access-keys/${KEY}/rotations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      }),
      params: { id: KEY },
    } as never)

    expect(res.status).toBe(201)
    expect(res.headers.get("location")).toBe(`/api/v1/integration-access-keys/${KEY}`)
    expect(mockRotateIntegrationKeyToken).toHaveBeenCalledWith({ keyId: KEY, tenantId: TENANT, overlapSeconds: 0 })
    const body = await res.json()
    expect(body.data.id).toBe(KEY)
    expect(body.data.plaintextToken).toBe("igk_new_secret")
    expect(body.data.tokenHash).toBeUndefined()
    expect(auditOptions.at(-1)).toEqual(
      expect.objectContaining({
        resourceId: KEY,
        forceLog: true,
        details: {
          change: {
            v: 1,
            fields: ["tokenHash", "previousTokenHash", "previousTokenExpiresAt", "rotatedAt"],
            masked: ["tokenHash", "previousTokenHash", "previousTokenExpiresAt"],
          },
        },
      }),
    )
    expect(JSON.stringify(auditOptions)).not.toContain("igk_new_secret")
  })

  it("preserves the immediate-rotation default for bodyless POSTs", async () => {
    const res = await POST({
      request: new Request(`http://localhost/api/v1/integration-access-keys/${KEY}/rotations`, { method: "POST" }),
      params: { id: KEY },
    } as never)

    expect(res.status).toBe(201)
    expect(mockRotateIntegrationKeyToken).toHaveBeenCalledWith({ keyId: KEY, tenantId: TENANT, overlapSeconds: 0 })
  })
})

afterAll(() => {
  mock.restore()
})
