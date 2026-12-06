import { afterAll, beforeAll, describe, expect, it, mock, setDefaultTimeout } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { DATABASE_FIXTURE_TIMEOUT_MS } from "../../../../../lib/server/pg-test-timeouts.test-fixture"
import { sql, eq } from "drizzle-orm"
import type { AuthContext } from "#lib/server/auth.ts"

const TEST_TENANT_ID = "22222222-3333-4444-8555-666666666666"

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
    "[agent-bootstrap.integration] skipped — only runs against a dedicated database whose name contains 'test' (set DATABASE_URL accordingly)",
  )
}

const TEST_USER_ID = "33333333-4444-5555-8666-777777777777"

function consoleCaller(tenantId: string, userId: string, email: string): AuthContext {
  return { tenantId, userId, subjectSpace: "console", email, roles: [], session: null }
}

let mockAuth: AuthContext = consoleCaller(TEST_TENANT_ID, TEST_USER_ID, "test-bootstrap-user@ellmgate.invalid")

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => mockAuth,
}))

import * as actualModelsDev from "#lib/server/models-dev.ts"
import * as actualLicenseFeatures from "#lib/server/license-features.ts"
import * as actualAudit from "#lib/server/audit.ts"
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
const realAudit = { ...actualAudit }
const assuranceChanges: Array<Record<string, unknown>> = []
mock.module("#lib/server/audit.ts", () => ({
  ...realAudit,
  auditLogSessionAssuranceChange: async (change: Record<string, unknown>) => {
    assuranceChanges.push(change)
  },
  auditLogSessionAssurancePending: async () => {},
}))

mock.module("#lib/server/models-dev.ts", () => modelsDevFixture(realModelsDev))
mock.module("#lib/server/license-features.ts", () => ({
  ...realLicenseFeatures,
  getEffectiveLicenseContext: async (tenantId: string) => {
    const ctx = await realLicenseFeatures.getEffectiveLicenseContext(tenantId)
    return forceLicensed ? { ...ctx, licensed: true } : ctx
  },
}))

describe.skipIf(!available)("POST /api/v1/device/bootstrap (integration — real Postgres)", () => {
  beforeAll(async () => {
    const { db } = await import("#db")
    const { tenantTable, policyTable } = await import("#schema")
    await db().delete(tenantTable).where(eq(tenantTable.id, TEST_TENANT_ID))
    await db()
      .insert(tenantTable)
      .values({
        id: TEST_TENANT_ID,
        name: "Agent Bootstrap Integration Test Tenant",
        slug: `agent-bootstrap-integration-test-${TEST_TENANT_ID}`,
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
        rules: [{ permission: "bash", intent: "delete", pathPattern: "secrets/**", action: "deny" }],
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

  it("delivers the Shell Intent Matcher rule's fields intact via bootstrap too", async () => {
    const { POST } = await import("./+server")
    const request = new Request("http://localhost/api/v1/device/bootstrap", {
      headers: { Authorization: "Bearer irrelevant-mocked-auth" },
    })
    const response = await POST({ request, url: new URL(request.url) } as never)
    expect(response.status).toBe(200)
    const body = (await response.json()) as { config: { toolPermissions: Array<Record<string, unknown>> } }

    const intentRule = body.config.toolPermissions.find((r) => r.permission === "bash" && r.intent === "delete")
    expect(intentRule).toBeDefined()
    expect(intentRule).toMatchObject({
      permission: "bash",
      pattern: "*",
      intent: "delete",
      pathPattern: "secrets/**",
      action: "deny",
    })
  })

  it("signs the recorded session assurance and keeps it against a stray token without auth_time", async () => {
    const { POST } = await import("./+server")
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
    const issuer = "https://idp.bootstrap-assurance.example.com"
    const bearer = (claims: Record<string, unknown>) =>
      [encode({ alg: "RS256" }), encode({ iss: issuer, ...claims }), "signature"].join(".")
    const call = async (authorization: string, fresh = false) => {
      const headers: Record<string, string> = { Authorization: authorization, "Content-Type": "application/json" }
      const body = JSON.stringify(fresh ? { freshSignIn: true } : {})
      const request = new Request("http://localhost/api/v1/device/bootstrap", { method: "POST", headers, body })
      const response = await POST({ request, url: new URL(request.url) } as never)
      expect(response.status).toBe(200)
      return ((await response.json()) as { tenant: { agentSessionAssurance: string } }).tenant.agentSessionAssurance
    }
    const now = Math.floor(Date.now() / 1000)
    expect(await call(`Bearer ${bearer({ sub: "u", auth_time: now })}`)).toBe("idp_auth_time")
    expect(await call(`Bearer ${bearer({ sub: "u", iat: now })}`)).toBe("idp_auth_time")
    expect(await call(`Bearer ${bearer({ sub: "u", iat: now })}`, true)).toBe("idp_auth_time")
    expect(await call(`Bearer ${bearer({ sub: "v", iat: now })}`, true)).toBe("idp_auth_time")
    expect(await call(`Bearer ${bearer({ sub: "w", iat: now })}`, true)).toBe("idp_auth_time")
    const { AgentSessionAssurance } = await import("#lib/server/agent-session-assurance.ts")
    expect((await AgentSessionAssurance.status(TEST_TENANT_ID, issuer)).level).toBe("idp_auth_time")
    expect((await AgentSessionAssurance.status(TEST_TENANT_ID, issuer)).pendingDowngrade?.observations).toBe(3)
    expect(assuranceChanges.map((change) => change.cause)).toEqual(["observed"])
  })
})

describe.skipIf(!available)(
  "POST /api/v1/device/bootstrap sandbox policy identity resolution (integration — real Postgres)",
  () => {
    const SANDBOX_TENANT_ID = "44444444-5555-4666-8777-888888888888"
    const SANDBOX_USER_UUID = "55555555-6666-4777-8888-999999999999"
    const SANDBOX_IDP_USER_ID = "local:sandbox-bootstrap-test@ellmgate.invalid"

    beforeAll(async () => {
      const { db } = await import("#db")
      const { tenantTable, userTable, sandboxPolicyTable } = await import("#schema")
      await db().delete(tenantTable).where(eq(tenantTable.id, SANDBOX_TENANT_ID))
      await db()
        .insert(tenantTable)
        .values({
          id: SANDBOX_TENANT_ID,
          name: "Agent Bootstrap Sandbox Identity Test Tenant",
          slug: `agent-bootstrap-sandbox-identity-test-${SANDBOX_TENANT_ID}`,
          entraDirectoryId: SANDBOX_TENANT_ID,
          idpDirectoryId: SANDBOX_TENANT_ID,
          auditSigningKeyEnc: await testAuditSigningKeyEnc(),
        })
      await db().insert(userTable).values({
        id: SANDBOX_USER_UUID,
        tenantId: SANDBOX_TENANT_ID,
        entraObjectId: SANDBOX_USER_UUID,
        idpUserId: SANDBOX_IDP_USER_ID,
        email: "sandbox-bootstrap-test@ellmgate.invalid",
        displayName: "Sandbox Bootstrap Test",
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
      mockAuth = consoleCaller(SANDBOX_TENANT_ID, SANDBOX_USER_UUID, "sandbox-bootstrap-test@ellmgate.invalid")
    })

    afterAll(async () => {
      const { db } = await import("#db")
      const { tenantTable } = await import("#schema")
      await db().delete(tenantTable).where(eq(tenantTable.id, SANDBOX_TENANT_ID))
      mockAuth = consoleCaller(TEST_TENANT_ID, TEST_USER_ID, "test-bootstrap-user@ellmgate.invalid")
    })

    it("matches a user-scoped sandbox policy for a local/community bearer whose token subject is the raw user.id, not the idpUserId", async () => {
      const { POST } = await import("./+server")
      const request = new Request("http://localhost/api/v1/device/bootstrap", {
        headers: { Authorization: "Bearer irrelevant-mocked-auth" },
      })
      const response = await POST({ request, url: new URL(request.url) } as never)
      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        config: { sandbox?: { entries: Array<Record<string, unknown>> } }
      }

      expect(body.config.sandbox).toBeDefined()
      expect(body.config.sandbox?.entries).toContainEqual({
        scope: "user",
        scopeId: SANDBOX_IDP_USER_ID,
        spec: { mode: "strict", allowNetwork: false, allowHosts: [], allowPaths: [] },
      })
    })
  },
)

describe.skipIf(!available)("POST /api/v1/device/bootstrap web search policy (integration — real Postgres)", () => {
  const CONFIGURED_TENANT_ID = "77770000-0000-4000-8000-000000000001"
  const MINIMAL_TENANT_ID = "77770000-0000-4000-8000-000000000002"
  const UNCONFIGURED_TENANT_ID = "77770000-0000-4000-8000-000000000003"

  async function seedTenant(id: string): Promise<void> {
    const { db } = await import("#db")
    const { tenantTable } = await import("#schema")
    await db().delete(tenantTable).where(eq(tenantTable.id, id))
    await db()
      .insert(tenantTable)
      .values({
        id,
        name: "Agent Bootstrap Web Search Test Tenant",
        slug: `bootstrap-web-search-test-${id}`,
        entraDirectoryId: id,
        idpDirectoryId: id,
        auditSigningKeyEnc: await testAuditSigningKeyEnc(),
      })
  }

  async function fetchWebSearch(tenantId: string): Promise<Record<string, unknown> | undefined> {
    mockAuth = { ...mockAuth, tenantId, userId: "77770000-0000-4000-8000-0000000000ff" }
    const { POST } = await import("./+server")
    const request = new Request("http://localhost/api/v1/device/bootstrap", {
      headers: { Authorization: "Bearer irrelevant-mocked-auth" },
    })
    const response = await POST({ request, url: new URL(request.url) } as never)
    expect(response.status).toBe(200)
    const body = (await response.json()) as { config: { webSearch?: Record<string, unknown> } }
    return body.config.webSearch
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
    mockAuth = consoleCaller(TEST_TENANT_ID, TEST_USER_ID, "test-bootstrap-user@ellmgate.invalid")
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

describe.skipIf(!available)("POST /api/v1/device/bootstrap model context limits (integration — real Postgres)", () => {
  const LIMIT_TENANT_ID = "88880000-0000-4000-8000-000000000002"
  const previousAuth = { ...mockAuth }

  beforeAll(async () => {
    await seedModelLimitTenant(LIMIT_TENANT_ID, `agent-bootstrap-model-limit-test-${LIMIT_TENANT_ID}`)
    mockAuth = { ...mockAuth, tenantId: LIMIT_TENANT_ID }
    forceLicensed = true
  })

  afterAll(async () => {
    forceLicensed = false
    mockAuth = previousAuth
    await removeModelLimitTenant(LIMIT_TENANT_ID)
  })

  it("sends the catalogue limit for a catalogued model and omits it for an unknown one", async () => {
    const { POST } = await import("./+server")
    const request = new Request("http://localhost/api/v1/device/bootstrap", {
      headers: { Authorization: "Bearer irrelevant-mocked-auth" },
    })
    const response = await POST({ request, url: new URL(request.url) } as never)
    expect(response.status).toBe(200)
    const body = await response.json()
    const models = body.config.approvedModels as Array<Record<string, unknown>>
    const catalogued = models.find((m) => m.modelId === CATALOGUED_MODEL_ID)
    const unknown = models.find((m) => m.modelId === UNKNOWN_MODEL_ID)
    expect(catalogued?.limit).toEqual(CATALOGUED_LIMIT)
    expect(unknown).toBeDefined()
    expect(unknown).not.toHaveProperty("limit")
  })
})

describe.skipIf(!available)(
  "POST /api/v1/device/bootstrap workspace memory policy (integration — real Postgres)",
  () => {
    const CONFIGURED_TENANT_ID = "79790000-0000-4000-8000-000000000001"
    const UNCONFIGURED_TENANT_ID = "79790000-0000-4000-8000-000000000002"
    const previousAuth = { ...mockAuth }

    async function seedTenant(id: string): Promise<void> {
      const { db } = await import("#db")
      const { tenantTable } = await import("#schema")
      await db().delete(tenantTable).where(eq(tenantTable.id, id))
      await db()
        .insert(tenantTable)
        .values({
          id,
          name: "Agent Bootstrap Memory Policy Test Tenant",
          slug: `bootstrap-memory-policy-test-${id}`,
          entraDirectoryId: id,
          idpDirectoryId: id,
          auditSigningKeyEnc: await testAuditSigningKeyEnc(),
        })
    }

    async function fetchMemoryPolicy(tenantId: string): Promise<Record<string, unknown> | undefined> {
      mockAuth = { ...mockAuth, tenantId, userId: "79790000-0000-4000-8000-0000000000ff" }
      const { POST } = await import("./+server")
      const request = new Request("http://localhost/api/v1/device/bootstrap", {
        headers: { Authorization: "Bearer irrelevant-mocked-auth" },
      })
      const response = await POST({ request, url: new URL(request.url) } as never)
      expect(response.status).toBe(200)
      const body = (await response.json()) as { config: { memoryPolicy?: Record<string, unknown> } }
      return body.config.memoryPolicy
    }

    beforeAll(async () => {
      const { withTenantDbTransaction } = await import("#db")
      const { memoryPolicyTable } = await import("#schema")
      await seedTenant(CONFIGURED_TENANT_ID)
      await seedTenant(UNCONFIGURED_TENANT_ID)
      await withTenantDbTransaction(CONFIGURED_TENANT_ID, (tx) =>
        tx.insert(memoryPolicyTable).values({
          tenantId: CONFIGURED_TENANT_ID,
          enabled: true,
          retentionDays: 30,
          maxFactsPerWorkspace: 250,
          disallowedHalls: ["personal"],
          digestTokens: 300,
        }),
      )
    })

    afterAll(async () => {
      const { db } = await import("#db")
      const { tenantTable } = await import("#schema")
      for (const id of [CONFIGURED_TENANT_ID, UNCONFIGURED_TENANT_ID]) {
        await db().delete(tenantTable).where(eq(tenantTable.id, id))
      }
      mockAuth = previousAuth
    })

    it("sends the tenant's workspace memory policy", async () => {
      expect(await fetchMemoryPolicy(CONFIGURED_TENANT_ID)).toEqual({
        enabled: true,
        retentionDays: 30,
        maxFactsPerWorkspace: 250,
        disallowedHalls: ["personal"],
        digestTokens: 300,
      })
    })

    it("sends memory off when the tenant has not configured it", async () => {
      expect(await fetchMemoryPolicy(UNCONFIGURED_TENANT_ID)).toEqual({
        enabled: false,
        retentionDays: 0,
        maxFactsPerWorkspace: 0,
        disallowedHalls: [],
        digestTokens: 200,
      })
    })
  },
)

describe.skipIf(!available)("POST /api/v1/device/bootstrap managed skill names (integration — real Postgres)", () => {
  const SKILL_TENANT_ID = "79790000-0000-4000-8000-000000000010"
  const previousAuth = { ...mockAuth }

  beforeAll(async () => {
    const { db } = await import("#db")
    const { tenantTable, managedSkillTable } = await import("#schema")
    await db().delete(tenantTable).where(eq(tenantTable.id, SKILL_TENANT_ID))
    await db()
      .insert(tenantTable)
      .values({
        id: SKILL_TENANT_ID,
        name: "Agent Bootstrap Skill Name Test Tenant",
        slug: `bootstrap-skill-name-test-${SKILL_TENANT_ID}`,
        entraDirectoryId: SKILL_TENANT_ID,
        idpDirectoryId: SKILL_TENANT_ID,
        auditSigningKeyEnc: await testAuditSigningKeyEnc(),
      })
    await db()
      .insert(managedSkillTable)
      .values([
        { tenantId: SKILL_TENANT_ID, name: "CON", description: "Legacy", content: "Legacy body", disabled: false },
        {
          tenantId: SKILL_TENANT_ID,
          name: "code-review",
          description: "Valid",
          content: "Valid body",
          disabled: false,
        },
      ])
  })

  afterAll(async () => {
    const { db } = await import("#db")
    const { tenantTable } = await import("#schema")
    await db().delete(tenantTable).where(eq(tenantTable.id, SKILL_TENANT_ID))
    mockAuth = previousAuth
  })

  it("never sends a stored skill whose name the engine refuses", async () => {
    mockAuth = { ...mockAuth, tenantId: SKILL_TENANT_ID, userId: "79790000-0000-4000-8000-0000000000fe" }
    const { POST } = await import("./+server")
    const request = new Request("http://localhost/api/v1/device/bootstrap", {
      headers: { Authorization: "Bearer irrelevant-mocked-auth" },
    })
    const response = await POST({ request, url: new URL(request.url) } as never)
    expect(response.status).toBe(200)
    const body = (await response.json()) as { config: { managedSkills: Array<{ name: string }> } }
    expect(body.config.managedSkills.map((skill) => skill.name)).toEqual(["code-review"])
    expect(body.config).not.toHaveProperty("instructions")
  })
})

describe.skipIf(!available)("POST /api/v1/device/bootstrap network proxy (integration — real Postgres)", () => {
  const CONFIGURED_TENANT_ID = "78780000-0000-4000-8000-000000000001"
  const DISABLED_TENANT_ID = "78780000-0000-4000-8000-000000000002"
  const UNCONFIGURED_TENANT_ID = "78780000-0000-4000-8000-000000000003"

  async function seedTenant(id: string): Promise<void> {
    const { db } = await import("#db")
    const { tenantTable } = await import("#schema")
    await db().delete(tenantTable).where(eq(tenantTable.id, id))
    await db()
      .insert(tenantTable)
      .values({
        id,
        name: "Agent Bootstrap Network Proxy Test Tenant",
        slug: `bootstrap-network-proxy-test-${id}`,
        entraDirectoryId: id,
        idpDirectoryId: id,
        auditSigningKeyEnc: await testAuditSigningKeyEnc(),
      })
  }

  async function fetchNetworkProxy(tenantId: string): Promise<Record<string, unknown> | undefined> {
    mockAuth = { ...mockAuth, tenantId, userId: "78780000-0000-4000-8000-0000000000ff" }
    const { POST } = await import("./+server")
    const request = new Request("http://localhost/api/v1/device/bootstrap", {
      headers: { Authorization: "Bearer irrelevant-mocked-auth" },
    })
    const response = await POST({ request, url: new URL(request.url) } as never)
    expect(response.status).toBe(200)
    const body = (await response.json()) as { config: { networkProxy?: Record<string, unknown> } }
    return body.config.networkProxy
  }

  beforeAll(async () => {
    const { saveNetworkProxySettings } = await import("#lib/server/network-proxy-settings.ts")
    await seedTenant(CONFIGURED_TENANT_ID)
    await seedTenant(DISABLED_TENANT_ID)
    await seedTenant(UNCONFIGURED_TENANT_ID)
    await saveNetworkProxySettings(
      CONFIGURED_TENANT_ID,
      {
        enabled: true,
        url: "http://proxy.corp.example:8080",
        bypass: ["corp.example", "10.0.0.0/8"],
        credentials: { username: "svc-proxy", password: "proxy-secret" },
      },
      null,
    )
    await saveNetworkProxySettings(
      DISABLED_TENANT_ID,
      { enabled: false, url: "http://proxy.corp.example:8080", bypass: [] },
      null,
    )
  })

  afterAll(async () => {
    const { db } = await import("#db")
    const { tenantTable } = await import("#schema")
    for (const id of [CONFIGURED_TENANT_ID, DISABLED_TENANT_ID, UNCONFIGURED_TENANT_ID]) {
      await db().delete(tenantTable).where(eq(tenantTable.id, id))
    }
    mockAuth = consoleCaller(TEST_TENANT_ID, TEST_USER_ID, "test-bootstrap-user@ellmgate.invalid")
  })

  it("delivers the enabled proxy with its decrypted credentials in the signed config", async () => {
    expect(await fetchNetworkProxy(CONFIGURED_TENANT_ID)).toEqual({
      url: "http://proxy.corp.example:8080",
      bypass: ["corp.example", "10.0.0.0/8"],
      credentials: { username: "svc-proxy", password: "proxy-secret" },
    })
  })

  it("omits the proxy when it is disabled or was never configured", async () => {
    expect(await fetchNetworkProxy(DISABLED_TENANT_ID)).toBeUndefined()
    expect(await fetchNetworkProxy(UNCONFIGURED_TENANT_ID)).toBeUndefined()
  })
})

describe.skipIf(!available)("POST /api/v1/device/bootstrap trusted authorities (integration — real Postgres)", () => {
  const TENANT_ID = "79790000-0000-4000-8000-000000000001"

  beforeAll(async () => {
    const { db } = await import("#db")
    const { tenantTable } = await import("#schema")
    await db().delete(tenantTable).where(eq(tenantTable.id, TENANT_ID))
    await db()
      .insert(tenantTable)
      .values({
        id: TENANT_ID,
        name: "Agent Bootstrap Trusted Authority Test Tenant",
        slug: `bootstrap-trusted-ca-test-${TENANT_ID}`,
        entraDirectoryId: TENANT_ID,
        idpDirectoryId: TENANT_ID,
        auditSigningKeyEnc: await testAuditSigningKeyEnc(),
      })
  })

  afterAll(async () => {
    const { db } = await import("#db")
    const { tenantTable } = await import("#schema")
    await db().delete(tenantTable).where(eq(tenantTable.id, TENANT_ID))
    mockAuth = consoleCaller(TEST_TENANT_ID, TEST_USER_ID, "test-bootstrap-user@ellmgate.invalid")
  })

  it("delivers saved authorities and omits the block when there are none", async () => {
    const { createCertificateAuthority } = await import("@vindcom/platform-core/testing/test-pki")
    const { saveTrustedCertificates } = await import("#lib/server/network-trust-settings.ts")
    mockAuth = { ...mockAuth, tenantId: TENANT_ID, userId: "79790000-0000-4000-8000-0000000000ff" }
    const { POST } = await import("./+server")
    const fetchConfig = async () => {
      const request = new Request("http://localhost/api/v1/device/bootstrap", {
        headers: { Authorization: "Bearer irrelevant-mocked-auth" },
      })
      const response = await POST({ request, url: new URL(request.url) } as never)
      expect(response.status).toBe(200)
      return ((await response.json()) as { config: { trustedCaCertificates?: string[] } }).config
    }
    expect((await fetchConfig()).trustedCaCertificates).toBeUndefined()
    const authority = await createCertificateAuthority("Bootstrap Inspection Root")
    await saveTrustedCertificates(TENANT_ID, { certificates: [authority.certPem] }, null)
    expect((await fetchConfig()).trustedCaCertificates).toEqual([authority.certPem])
  })
})
