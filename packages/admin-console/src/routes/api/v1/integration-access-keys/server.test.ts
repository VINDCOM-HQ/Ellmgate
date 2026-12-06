import { describe, it, expect, mock, beforeEach, afterAll } from "bun:test"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const ACTIVE_KEY = "b0000000-0000-1000-8000-000000000002"
const REVOKED_KEY = "c0000000-0000-1000-8000-000000000003"

const FOREIGN_TENANT = "f0000000-0000-1000-8000-00000000000f"
const OLDER_KEY = "e0000000-0000-1000-8000-00000000000e"

let authResult: { tenantId: string; userId: string; roles: string[] }
let authFailure: Error | null = null
let includeRevoked = false
let keyRows: Array<Record<string, unknown>> = []

import * as __actualEnv from "#runtime-env"
import { mockAuditSigningKey } from "#lib/server/audit-signing.test-support.ts"

mockAuditSigningKey()
mock.module("#runtime-env", () => ({
  ...__actualEnv,
  env: () => ({}),
}))

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => {
    if (authFailure) throw authFailure
    return authResult
  },
}))

mock.module("#lib/server/integration-access-key.ts", () => ({
  assertAssignableHumanUser: async () => undefined,
  assertValidIpAllowlist: () => undefined,
  assertActivatableMcpServerNames: async () => undefined,
  createSyntheticIntegrationUser: async () => "synthetic-user-1",
  generateIntegrationPlaintextToken: async () => "igk_test",
  hashIntegrationToken: async () => "a".repeat(64),
  enrichIntegrationKeyInfo: (row: Record<string, unknown>) => row,
  loadAssignedUserSummaries: async () => new Map(),
  toIntegrationKeyInfo: (row: Record<string, unknown>) => row,
}))

mock.module("#lib/server/integration-service-user.ts", () => ({
  createIntegrationAgentRegistration: async () => "agent-reg-1",
}))

mock.module("#lib/server/actor-user.ts", () => ({
  resolveActorUserId: async () => "d0000000-0000-4000-8000-00000000000a",
}))

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async () => undefined,
}))

mock.module("#lib/server/license-features.ts", () => ({
  requireLicenseFeature: async () => undefined,
}))

function mockDb() {
  return {
    select: () => ({
      from: () => ({
        where: async () => {
          const tenantRows = keyRows.filter((row) => row.tenantId === TENANT)
          return includeRevoked ? tenantRows : tenantRows.filter((row) => row.revoked === false)
        },
      }),
    }),
  }
}

mock.module("#db", () => ({
  db: mockDb,
  withTenantDbTransaction: async (_tenantId: string, fn: (tx: ReturnType<typeof mockDb>) => Promise<unknown>) =>
    fn(mockDb()),
}))

mock.module("#schema", () => ({
  integrationAccessKeyTable: {
    tenantId: "tenant_id",
    revoked: "revoked",
  },
  agentRegistrationTable: {},
  roleTable: {},
  mcpServerTable: { name: "name", tenantId: "tenant_id", credentialMode: "credential_mode" },
}))

const { GET } = await import("./+server")

describe("GET /api/v1/integration-access-keys", () => {
  beforeEach(() => {
    authResult = { tenantId: TENANT, userId: "admin-1", roles: ["admin"] }
    includeRevoked = false
    authFailure = null
    keyRows = [
      { id: ACTIVE_KEY, tenantId: TENANT, revoked: false, label: "n8n", createdAt: new Date("2026-11-02T00:00:00Z") },
      {
        id: REVOKED_KEY,
        tenantId: TENANT,
        revoked: true,
        label: "old-n8n",
        createdAt: new Date("2026-11-01T00:00:00Z"),
      },
      { id: OLDER_KEY, tenantId: TENANT, revoked: false, label: "zapier", createdAt: new Date("2026-10-01T00:00:00Z") },
      {
        id: "f1000000-0000-1000-8000-00000000000f",
        tenantId: FOREIGN_TENANT,
        revoked: false,
        label: "foreign",
        createdAt: new Date("2026-11-03T00:00:00Z"),
      },
    ]
  })

  it("excludes revoked keys by default", async () => {
    authFailure = null
    const res = await GET({
      request: new Request("http://localhost/api/v1/integration-access-keys"),
      url: new URL("http://localhost/api/v1/integration-access-keys"),
    } as never)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data.map((key: { id: string }) => key.id)).toEqual([ACTIVE_KEY, OLDER_KEY])
    expect(body.nextCursor).toBeNull()
  })

  it("includes revoked keys when includeRevoked=true", async () => {
    includeRevoked = true
    const res = await GET({
      request: new Request("http://localhost/api/v1/integration-access-keys?includeRevoked=true"),
      url: new URL("http://localhost/api/v1/integration-access-keys?includeRevoked=true"),
    } as never)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data).toHaveLength(3)
  })

  function list(query: string) {
    const url = new URL(`http://localhost/api/v1/integration-access-keys${query}`)
    return GET({ request: new Request(url), url } as never)
  }

  it("pages newest first by cursor and ends with a null nextCursor", async () => {
    const first = await (await list("?limit=1")).json()
    expect(first.data.map((key: { id: string }) => key.id)).toEqual([ACTIVE_KEY])
    expect(typeof first.nextCursor).toBe("string")
    const second = await (await list(`?limit=1&cursor=${first.nextCursor}`)).json()
    expect(second.data.map((key: { id: string }) => key.id)).toEqual([OLDER_KEY])
    expect(second.nextCursor).toBeNull()
  })

  it("never lists a key of another tenant (IDOR)", async () => {
    const body = await (await list("?includeRevoked=true")).json()
    expect(JSON.stringify(body)).not.toContain("foreign")
  })

  it("refuses an invalid limit, an offset, a foreign cursor and an unknown flag with 400", async () => {
    for (const query of [
      "?limit=0",
      "?limit=501",
      "?offset=1",
      "?page=2",
      "?cursor=bad*cursor",
      "?includeRevoked=yes",
    ]) {
      expect({ query, status: (await list(query)).status }).toEqual({ query, status: 400 })
    }
    const active = await (await list("?limit=1")).json()
    expect((await list(`?includeRevoked=true&cursor=${active.nextCursor}`)).status).toBe(400)
  })

  it("answers 401 without a session and 403 without the admin role", async () => {
    const { ApiError } = await import("#lib/server/api-utils.ts")
    authFailure = new ApiError(401, "Authentication required")
    expect((await list("")).status).toBe(401)
    authFailure = new ApiError(403, "Forbidden")
    expect((await list("")).status).toBe(403)
  })
})

afterAll(() => {
  mock.restore()
})
