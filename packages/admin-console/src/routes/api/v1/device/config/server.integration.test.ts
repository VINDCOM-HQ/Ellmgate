import { afterAll, beforeAll, describe, expect, it, mock, setDefaultTimeout } from "bun:test"
import type { AuthContext } from "#lib/server/auth.ts"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { DATABASE_FIXTURE_TIMEOUT_MS } from "../../../../../lib/server/pg-test-timeouts.test-fixture"
import { sql, eq } from "drizzle-orm"

const TEST_TENANT_ID = "11111111-2222-4333-8444-555555555555"

function isDedicatedTestDatabase(): boolean {
  try {
    const name = new URL(process.env.DATABASE_URL ?? "").pathname.replace(/^\//, "")
    return /test/i.test(name)
  } catch {
    return false
  }
}

async function databaseReachable(): Promise<boolean> {
  try {
    const { db } = await import("#db")
    await db().execute(sql`SELECT 1`)
    return true
  } catch {
    return false
  }
}

const available = isDedicatedTestDatabase() && (await databaseReachable())

if (!available) {
  console.warn(
    "[agent-config.integration] skipped — only runs against a dedicated database whose name contains 'test' (set DATABASE_URL accordingly)",
  )
}

function consoleCaller(tenantId: string, userId: string, email: string): AuthContext {
  return { tenantId, userId, subjectSpace: "console", email, roles: [], session: null }
}

let mockAuth: AuthContext = consoleCaller(TEST_TENANT_ID, "test-user", "test-user@ellmgate.invalid")

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => mockAuth,
}))

import * as actualModelsDev from "#lib/server/models-dev.ts"
import * as actualLicenseFeatures from "#lib/server/license-features.ts"
import {
  CATALOGUED_LIMIT,
  CATALOGUED_MODEL_ID,
  UNKNOWN_MODEL_ID,
  modelsDevFixture,
  removeModelLimitTenant,
  seedModelLimitTenant,
} from "#lib/server/model-limits.test-fixture.ts"

setDefaultTimeout(DATABASE_FIXTURE_TIMEOUT_MS)

let forceLicensed = false
const realModelsDev = { ...actualModelsDev }
const realLicenseFeatures = { ...actualLicenseFeatures }

mock.module("#lib/server/models-dev.ts", () => modelsDevFixture(realModelsDev))
mock.module("#lib/server/license-features.ts", () => ({
  ...realLicenseFeatures,
  getEffectiveLicenseContext: async (tenantId: string) => {
    const ctx = await realLicenseFeatures.getEffectiveLicenseContext(tenantId)
    return forceLicensed ? { ...ctx, licensed: true } : ctx
  },
}))

describe.skipIf(!available)("GET /api/v1/device/config (integration — real Postgres)", () => {
  beforeAll(async () => {
    const { db } = await import("#db")
    const { tenantTable, policyTable } = await import("#schema")
    await db().delete(tenantTable).where(eq(tenantTable.id, TEST_TENANT_ID))
    await db()
      .insert(tenantTable)
      .values({
        id: TEST_TENANT_ID,
        name: "Agent Config Integration Test Tenant",
        slug: `agent-config-integration-test-${TEST_TENANT_ID}`,
        entraDirectoryId: TEST_TENANT_ID,
        idpDirectoryId: TEST_TENANT_ID,
        auditSigningKeyEnc: await testAuditSigningKeyEnc(),
      })
    await db()
      .insert(policyTable)
      .values({
        tenantId: TEST_TENANT_ID,
        name: "Deny destructive delete under secrets",
        type: "tool",
        rules: [
          { permission: "bash", intent: "delete", pathPattern: "secrets/**", action: "deny" },
          { permission: "shell", pattern: "rm -rf *", action: "deny" },
        ],
        roleIds: [],
        priority: 0,
        enabled: true,
      })
  })

  afterAll(async () => {
    const { db } = await import("#db")
    const { tenantTable } = await import("#schema")
    await db().delete(tenantTable).where(eq(tenantTable.id, TEST_TENANT_ID))
  })

  it("delivers the Shell Intent Matcher rule's fields intact, and the literal rule unaffected", async () => {
    const { GET } = await import("./+server")
    const request = new Request("http://localhost/api/v1/device/config", {
      headers: { Authorization: "Bearer irrelevant-mocked-auth" },
    })
    const response = await GET({ request, url: new URL(request.url) } as never)
    expect(response.status).toBe(200)
    const body = (await response.json()) as { toolPermissions: Array<Record<string, unknown>> }

    const intentRule = body.toolPermissions.find((r) => r.permission === "bash" && r.intent === "delete")
    expect(intentRule).toBeDefined()
    expect(intentRule).toMatchObject({
      permission: "bash",
      pattern: "*",
      intent: "delete",
      pathPattern: "secrets/**",
      action: "deny",
    })

    const literalRule = body.toolPermissions.find((r) => r.permission === "shell")
    expect(literalRule).toMatchObject({ permission: "shell", pattern: "rm -rf *", action: "deny" })
  })
})

describe.skipIf(!available)(
  "GET /api/v1/device/config sandbox policy identity resolution (integration — real Postgres)",
  () => {
    const SANDBOX_TENANT_ID = "66666666-7777-4888-8999-aaaaaaaaaaaa"
    const SANDBOX_USER_UUID = "77777777-8888-4999-8aaa-bbbbbbbbbbbb"
    const SANDBOX_IDP_USER_ID = "local:sandbox-config-test@ellmgate.invalid"

    beforeAll(async () => {
      const { db } = await import("#db")
      const { tenantTable, userTable, sandboxPolicyTable } = await import("#schema")
      await db().delete(tenantTable).where(eq(tenantTable.id, SANDBOX_TENANT_ID))
      await db()
        .insert(tenantTable)
        .values({
          id: SANDBOX_TENANT_ID,
          name: "Agent Config Sandbox Identity Test Tenant",
          slug: `agent-config-sandbox-identity-test-${SANDBOX_TENANT_ID}`,
          entraDirectoryId: SANDBOX_TENANT_ID,
          idpDirectoryId: SANDBOX_TENANT_ID,
          auditSigningKeyEnc: await testAuditSigningKeyEnc(),
        })
      await db().insert(userTable).values({
        id: SANDBOX_USER_UUID,
        tenantId: SANDBOX_TENANT_ID,
        entraObjectId: SANDBOX_USER_UUID,
        idpUserId: SANDBOX_IDP_USER_ID,
        email: "sandbox-config-test@ellmgate.invalid",
        displayName: "Sandbox Config Test",
        authSource: "local",
        enabled: true,
      })
      await db().insert(sandboxPolicyTable).values({
        tenantId: SANDBOX_TENANT_ID,
        scope: "user",
        scopeId: SANDBOX_IDP_USER_ID,
        mode: "strict",
        allowNetwork: false,
        allowHosts: [],
        allowPaths: [],
      })
      mockAuth = consoleCaller(SANDBOX_TENANT_ID, SANDBOX_USER_UUID, "sandbox-config-test@ellmgate.invalid")
    })

    afterAll(async () => {
      const { db } = await import("#db")
      const { tenantTable } = await import("#schema")
      await db().delete(tenantTable).where(eq(tenantTable.id, SANDBOX_TENANT_ID))
      mockAuth = consoleCaller(TEST_TENANT_ID, "test-user", "test-user@ellmgate.invalid")
    })

    it("matches a user-scoped sandbox policy for a local/community bearer whose token subject is the raw user.id, not the idpUserId", async () => {
      const { GET } = await import("./+server")
      const request = new Request("http://localhost/api/v1/device/config", {
        headers: { Authorization: "Bearer irrelevant-mocked-auth" },
      })
      const response = await GET({ request, url: new URL(request.url) } as never)
      expect(response.status).toBe(200)
      const body = (await response.json()) as { sandbox?: { entries: Array<Record<string, unknown>> } }

      expect(body.sandbox).toBeDefined()
      expect(body.sandbox?.entries).toContainEqual({
        scope: "user",
        scopeId: SANDBOX_IDP_USER_ID,
        spec: { mode: "strict", allowNetwork: false, allowHosts: [], allowPaths: [] },
      })
    })
  },
)

describe.skipIf(!available)("GET /api/v1/device/config web search policy (integration — real Postgres)", () => {
  const CONFIGURED_TENANT_ID = "66660000-0000-4000-8000-000000000001"
  const MINIMAL_TENANT_ID = "66660000-0000-4000-8000-000000000002"
  const UNCONFIGURED_TENANT_ID = "66660000-0000-4000-8000-000000000003"

  async function seedTenant(id: string): Promise<void> {
    const { db } = await import("#db")
    const { tenantTable } = await import("#schema")
    await db().delete(tenantTable).where(eq(tenantTable.id, id))
    await db()
      .insert(tenantTable)
      .values({
        id,
        name: "Agent Config Web Search Test Tenant",
        slug: `config-web-search-test-${id}`,
        entraDirectoryId: id,
        idpDirectoryId: id,
        auditSigningKeyEnc: await testAuditSigningKeyEnc(),
      })
  }

  async function fetchWebSearch(tenantId: string): Promise<Record<string, unknown> | undefined> {
    mockAuth = { ...mockAuth, tenantId, userId: "test-user" }
    const { GET } = await import("./+server")
    const request = new Request("http://localhost/api/v1/device/config", {
      headers: { Authorization: "Bearer irrelevant-mocked-auth" },
    })
    const response = await GET({ request, url: new URL(request.url) } as never)
    expect(response.status).toBe(200)
    const body = (await response.json()) as { webSearch?: Record<string, unknown> }
    return body.webSearch
  }

  beforeAll(async () => {
    const { db } = await import("#db")
    const { webSearchPolicyTable } = await import("#schema")
    await seedTenant(CONFIGURED_TENANT_ID)
    await seedTenant(MINIMAL_TENANT_ID)
    await seedTenant(UNCONFIGURED_TENANT_ID)
    await db()
      .insert(webSearchPolicyTable)
      .values({
        tenantId: CONFIGURED_TENANT_ID,
        mode: "blocklist",
        blockedDomains: ["Example.com"],
        blockedCategories: ["gambling", "piracy"],
        allowedDomains: ["www.docs.rs"],
        enabled: true,
        enforcement: "observe",
        recordSearchTerms: true,
        allowLocalServices: false,
      })
    await db()
      .insert(webSearchPolicyTable)
      .values({ tenantId: MINIMAL_TENANT_ID, blockedDomains: ["example.org"] })
  })

  afterAll(async () => {
    const { db } = await import("#db")
    const { tenantTable } = await import("#schema")
    for (const id of [CONFIGURED_TENANT_ID, MINIMAL_TENANT_ID, UNCONFIGURED_TENANT_ID]) {
      await db().delete(tenantTable).where(eq(tenantTable.id, id))
    }
    mockAuth = consoleCaller(TEST_TENANT_ID, "test-user", "test-user@ellmgate.invalid")
  })

  it("emits categories by id with the pack reference but never the search index location", async () => {
    const webSearch = await fetchWebSearch(CONFIGURED_TENANT_ID)
    expect(webSearch).toMatchObject({
      mode: "blocklist",
      enabled: true,
      allowedDomains: ["www.docs.rs"],
      enforcement: "observe",
      recordSearchTerms: true,
      allowLocalServices: false,
    })
    expect(webSearch).not.toHaveProperty("searchBackend")
    expect(webSearch).not.toHaveProperty("searxngUrl")
    const blocked = webSearch?.blockedDomains as string[]
    expect(blocked).toEqual(["example.com"])
    expect(webSearch?.blockedCategories).toEqual(["gambling", "piracy"])
    expect(webSearch?.categoryPack).toMatchObject({ sha256: expect.stringMatching(/^[0-9a-f]{64}$/) })
    expect(webSearch?.threatFeedPack).toBeNull()
  })

  it("emits the default settings for a row created with only a blocked domain", async () => {
    const webSearch = await fetchWebSearch(MINIMAL_TENANT_ID)
    expect(webSearch).toEqual({
      mode: "blocklist",
      blockedDomains: ["example.org"],
      allowedDomains: [],
      blockedCategories: [],
      categoryPack: expect.objectContaining({ sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }),
      threatFeedPack: null,
      enabled: true,
      enforcement: "enforce",
      recordSearchTerms: false,
      allowLocalServices: true,
    })
  })

  it("omits webSearch when the tenant has no policy row", async () => {
    expect(await fetchWebSearch(UNCONFIGURED_TENANT_ID)).toBeUndefined()
  })
})

describe.skipIf(!available)("GET /api/v1/device/config model context limits (integration — real Postgres)", () => {
  const LIMIT_TENANT_ID = "88880000-0000-4000-8000-000000000001"
  const previousAuth = { ...mockAuth }

  beforeAll(async () => {
    await seedModelLimitTenant(LIMIT_TENANT_ID, `agent-config-model-limit-test-${LIMIT_TENANT_ID}`)
    mockAuth = { ...mockAuth, tenantId: LIMIT_TENANT_ID }
    forceLicensed = true
  })

  afterAll(async () => {
    forceLicensed = false
    mockAuth = previousAuth
    await removeModelLimitTenant(LIMIT_TENANT_ID)
  })

  it("sends the catalogue limit for a catalogued model and omits it for an unknown one", async () => {
    const { GET } = await import("./+server")
    const request = new Request("http://localhost/api/v1/device/config", {
      headers: { Authorization: "Bearer irrelevant-mocked-auth" },
    })
    const response = await GET({ request, url: new URL(request.url) } as never)
    expect(response.status).toBe(200)
    const body = await response.json()
    const models = body.approvedModels as Array<Record<string, unknown>>
    const catalogued = models.find((m) => m.modelId === CATALOGUED_MODEL_ID)
    const unknown = models.find((m) => m.modelId === UNKNOWN_MODEL_ID)
    expect(catalogued?.limit).toEqual(CATALOGUED_LIMIT)
    expect(unknown).toBeDefined()
    expect(unknown).not.toHaveProperty("limit")
    expect(body).not.toHaveProperty("instructions")
  })
})

describe.skipIf(!available)("GET /api/v1/device/config provider default model (integration — real Postgres)", () => {
  const ORDER_TENANT_ID = "88880000-0000-4000-8000-000000000002"
  const FIRST_MODEL_ID = "gpt-order-first"
  const SECOND_MODEL_ID = "gpt-order-second"
  const previousAuth = { ...mockAuth }

  beforeAll(async () => {
    const { db } = await import("#db")
    const { llmConfigTable } = await import("#schema")
    const { encryptTenantField } = await import("#lib/server/secret-fields.ts")
    await seedModelLimitTenant(ORDER_TENANT_ID, `agent-config-model-order-test-${ORDER_TENANT_ID}`)
    await db().delete(llmConfigTable).where(eq(llmConfigTable.tenantId, ORDER_TENANT_ID))
    const providerConfigEnc = await encryptTenantField(
      { authType: "local" },
      ORDER_TENANT_ID,
      "llm_config.provider_config",
    )
    const added = (modelId: string, createdAt: Date) => ({
      tenantId: ORDER_TENANT_ID,
      providerId: "openai",
      modelId,
      enabled: true,
      providerConfigEnc,
      createdAt,
    })
    await db()
      .insert(llmConfigTable)
      .values(added(SECOND_MODEL_ID, new Date("2026-01-02T00:00:00Z")))
    await db()
      .insert(llmConfigTable)
      .values(added(FIRST_MODEL_ID, new Date("2026-01-01T00:00:00Z")))
    mockAuth = { ...mockAuth, tenantId: ORDER_TENANT_ID }
    forceLicensed = true
  })

  afterAll(async () => {
    forceLicensed = false
    mockAuth = previousAuth
    await removeModelLimitTenant(ORDER_TENANT_ID)
  })

  it("names the first model added as the provider default even when its row is stored after a later one", async () => {
    const { GET } = await import("./+server")
    const request = new Request("http://localhost/api/v1/device/config", {
      headers: { Authorization: "Bearer irrelevant-mocked-auth" },
    })
    const response = await GET({ request, url: new URL(request.url) } as never)
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.providerDefaults).toEqual([{ providerId: "openai", modelId: FIRST_MODEL_ID }])
  })
})

describe.skipIf(!available)("GET /api/v1/device/config network proxy (integration — real Postgres)", () => {
  const CONFIGURED_TENANT_ID = "68680000-0000-4000-8000-000000000001"
  const UNCONFIGURED_TENANT_ID = "68680000-0000-4000-8000-000000000002"

  async function seedTenant(id: string): Promise<void> {
    const { db } = await import("#db")
    const { tenantTable } = await import("#schema")
    await db().delete(tenantTable).where(eq(tenantTable.id, id))
    await db()
      .insert(tenantTable)
      .values({
        id,
        name: "Agent Config Network Proxy Test Tenant",
        slug: `config-network-proxy-test-${id}`,
        entraDirectoryId: id,
        idpDirectoryId: id,
        auditSigningKeyEnc: await testAuditSigningKeyEnc(),
      })
  }

  async function fetchConfig(
    tenantId: string,
  ): Promise<{ status: number; etag: string | null; body: Record<string, unknown> }> {
    mockAuth = { ...mockAuth, tenantId, userId: "test-user" }
    const { GET } = await import("./+server")
    const request = new Request("http://localhost/api/v1/device/config", {
      headers: { Authorization: "Bearer irrelevant-mocked-auth" },
    })
    const response = await GET({ request, url: new URL(request.url) } as never)
    return { status: response.status, etag: response.headers.get("etag"), body: await response.json() }
  }

  beforeAll(async () => {
    await seedTenant(CONFIGURED_TENANT_ID)
    await seedTenant(UNCONFIGURED_TENANT_ID)
  })

  afterAll(async () => {
    const { db } = await import("#db")
    const { tenantTable } = await import("#schema")
    for (const id of [CONFIGURED_TENANT_ID, UNCONFIGURED_TENANT_ID]) {
      await db().delete(tenantTable).where(eq(tenantTable.id, id))
    }
    mockAuth = consoleCaller(TEST_TENANT_ID, "test-user", "test-user@ellmgate.invalid")
  })

  it("delivers a newly saved proxy under a new ETag so agents refetch it", async () => {
    const before = await fetchConfig(CONFIGURED_TENANT_ID)
    expect(before.status).toBe(200)
    expect(before.body.networkProxy).toBeUndefined()
    const { saveNetworkProxySettings } = await import("#lib/server/network-proxy-settings.ts")
    await new Promise((resolve) => setTimeout(resolve, 5))
    await saveNetworkProxySettings(
      CONFIGURED_TENANT_ID,
      { enabled: true, url: "https://proxy.corp.example", bypass: ["<local>"] },
      null,
    )
    const after = await fetchConfig(CONFIGURED_TENANT_ID)
    expect(after.body.networkProxy).toEqual({ url: "https://proxy.corp.example", bypass: ["<local>"] })
    expect(after.etag).not.toBe(before.etag)
  })

  it("omits the proxy for a tenant that never configured one", async () => {
    expect((await fetchConfig(UNCONFIGURED_TENANT_ID)).body.networkProxy).toBeUndefined()
  })
})
