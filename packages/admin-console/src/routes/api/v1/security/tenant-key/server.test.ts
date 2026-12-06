import { describe, it, expect, mock, beforeEach, afterAll } from "bun:test"
import { PgDialect } from "drizzle-orm/pg-core"
import type { SQL } from "drizzle-orm"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "a0000000-0000-1000-8000-000000000001"

let authThrows = false
let authStatus: 401 | 403 = 403
let keyRows: Array<Record<string, unknown>> = []
let keyProvider: string | undefined
const whereClauses: unknown[] = []
const ringReads: string[] = []
const RING = {
  activeVersion: 2,
  rotation: {
    id: "d1000000-0000-4000-8000-000000000001",
    status: "running",
    phase: "resealing",
    fromVersion: 1,
    toVersion: 2,
    resealed: 3,
    remaining: 4,
    unreadable: 0,
    blockedReason: null,
    families: [{ family: "llm_config.provider_config", resealed: 3, remaining: 4, unreadable: 0 }],
    startedAt: "2026-11-28T00:00:00.000Z",
    updatedAt: "2026-11-28T00:00:01.000Z",
    completedAt: null,
  },
}

mock.module("#lib/server/data-key-rotation/status.ts", () => ({
  tenantDataKeyRingStatus: async (tenantId: string) => {
    ringReads.push(tenantId)
    return RING
  },
}))

import * as __actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({
  ...__actualEnv,
  env: () => ({ KEY_PROVIDER: keyProvider }),
}))

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => {
    if (authThrows)
      throw new ApiError(
        authStatus,
        authStatus === 401 ? "Unauthorized" : "Insufficient permissions: admin role required",
      )
    return { tenantId: TENANT, userId: "admin-1", roles: ["admin"] }
  },
}))

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: async (condition: unknown) => {
          whereClauses.push(condition)
          return keyRows.filter((row) => row.tenantId === TENANT)
        },
      }),
    }),
  }),
}))

mock.module("#schema", () => ({
  tenantDataKeyTable: {
    tenantId: "tenant_id",
    provider: "provider",
    createdAt: "created_at",
    rotatedAt: "rotated_at",
  },
}))

const { GET } = await import("./+server")

function call() {
  return GET({
    request: new Request("http://localhost/api/v1/security/tenant-key"),
    url: new URL("http://localhost/api/v1/security/tenant-key"),
  } as never)
}

describe("GET /api/v1/security/tenant-key", () => {
  beforeEach(() => {
    authThrows = false
    authStatus = 403
    keyProvider = undefined
    keyRows = []
    whereClauses.length = 0
  })

  it("returns the tenant data key status for an initialised key", async () => {
    keyProvider = "vault"
    keyRows = [
      {
        tenantId: TENANT,
        provider: "vault",
        createdAt: "2026-01-01T00:00:00.000Z",
        rotatedAt: "2026-06-01T00:00:00.000Z",
      },
    ]
    const res = await call()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data.keyProvider).toBe("vault")
    expect(body.data.initialised).toBe(true)
    expect(body.data.provider).toBe("vault")
    expect(body.data.createdAt).toBe("2026-01-01T00:00:00.000Z")
    expect(body.data.rotatedAt).toBe("2026-06-01T00:00:00.000Z")
    expect(body.data.cryptoPeriodDays).toBe(365)
    expect(typeof body.data.ageDays).toBe("number")
    expect(typeof body.data.overdue).toBe("boolean")
    expect(typeof body.data.dueInDays).toBe("number")
  })

  it("reports the active key version and the latest rotation's progress for the caller's tenant", async () => {
    keyRows = [{ tenantId: TENANT, provider: "builtin", createdAt: "2026-01-01T00:00:00.000Z", rotatedAt: null }]
    ringReads.length = 0
    const body = await (await call()).json()
    expect(body.data.activeVersion).toBe(2)
    expect(body.data.rotation).toEqual(RING.rotation)
    expect(ringReads).toEqual([TENANT])
  })

  it("defaults the provider to builtin and reports uninitialised when no key row exists", async () => {
    const res = await call()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data.keyProvider).toBe("builtin")
    expect(body.data.initialised).toBe(false)
    expect(body.data.provider).toBeNull()
    expect(body.data.rotatedAt).toBeNull()
  })

  it("is admin-gated (403 when the role check fails)", async () => {
    authThrows = true
    const res = await call()
    expect(res.status).toBe(403)
  })
})

describe("GET /api/v1/security/tenant-key access", () => {
  beforeEach(() => {
    authThrows = false
    authStatus = 403
    keyRows = []
    whereClauses.length = 0
  })

  it("answers 401 without a session and never reads a key row", async () => {
    authThrows = true
    authStatus = 401
    expect((await call()).status).toBe(401)
    expect(whereClauses).toEqual([])
  })

  it("filters the key lookup by the caller's tenant and never reports a foreign tenant's key", async () => {
    keyRows = [
      { tenantId: "f9000000-0000-4000-8000-000000000009", provider: "kms", createdAt: new Date(0), rotatedAt: null },
    ]
    const response = await call()
    const body = (await response.json()) as { data: { initialised: boolean; provider: string | null } }
    expect(body.data).toMatchObject({ initialised: false, provider: null })
    const params = whereClauses.map((clause) => new PgDialect().sqlToQuery(clause as SQL).params)
    expect(params).toHaveLength(1)
    expect(params.flat()).toContain(TENANT)
    expect(params.flat()).not.toContain("f9000000-0000-4000-8000-000000000009")
  })
})

afterAll(() => {
  mock.restore()
})
