import { describe, it, expect, mock, beforeEach, afterAll } from "bun:test"
import { identityProviderTable, tenantTable } from "#schema"

const KEY = "a".repeat(64)
let identityProviderRows: Array<Record<string, unknown>> = []
let tenantRows: Array<Record<string, unknown>> = []
let tenantReadError: Error | null = null

import * as __actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({ ...__actualEnv, env: () => ({ ENCRYPTION_KEY: KEY }) }))

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
}))

function rowsFor(table: unknown): Array<Record<string, unknown>> {
  if (table === identityProviderTable) return identityProviderRows
  if (table === tenantTable) {
    if (tenantReadError) throw tenantReadError
    return tenantRows
  }
  return []
}

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({ limit: async () => rowsFor(table) }),
      }),
    }),
  }),
}))

const { IdentityProviderStore } = await import("./identity-provider-store")
const { resolveAuthMode, ssoEnvConfigured } = await import("./auth-mode")

function enabledIdentityProvider(): Record<string, unknown> {
  return {
    singleton: true,
    provider: "entra",
    adminClientId: "app-a",
    adminClientSecretEnc: null,
    agentClientIds: ["app-b"],
    additionalAudiences: [],
    tenantDirectoryId: "tid",
    domain: null,
    discoveryUrl: null,
    scopes: null,
    claimUserId: null,
    claimEmail: null,
    claimGroups: null,
    enabled: true,
  }
}

function deploymentTenant(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "deployment-tenant",
    idpDirectoryId: "local",
    entraDirectoryId: "00000000-0000-0000-0000-000000000000",
    licenseTier: "enterprise",
    licenseStatus: "active",
    licenseExpiresAt: null,
    gracePeriodUntil: null,
    lastLicenseCheckAt: null,
    licenseKeyEnc: "sealed-licence-key",
    licenseFeatures: null,
    ...overrides,
  }
}

async function modeWith(tenant: Record<string, unknown> | null): Promise<string> {
  tenantRows = tenant ? [tenant] : []
  identityProviderRows = [enabledIdentityProvider()]
  await IdentityProviderStore.refresh()
  return resolveAuthMode()
}

describe("auth mode follows the deployment licence (real licence resolution)", () => {
  beforeEach(() => {
    IdentityProviderStore.reset()
    identityProviderRows = []
    tenantRows = []
    tenantReadError = null
  })

  it("switches to oidc on an active Enterprise licence", async () => {
    expect(await modeWith(deploymentTenant())).toBe("oidc")
    expect(ssoEnvConfigured()).toBe(true)
  })

  it("keeps oidc during the grace period", async () => {
    expect(await modeWith(deploymentTenant({ licenseStatus: "grace_period" }))).toBe("oidc")
  })

  it("falls back to local once the Enterprise licence has expired", async () => {
    expect(await modeWith(deploymentTenant({ licenseStatus: "expired" }))).toBe("local")
    expect(ssoEnvConfigured()).toBe(false)
  })

  it("stays local on a Community licence even when an enabled identity provider is saved", async () => {
    expect(await modeWith(deploymentTenant({ licenseTier: "community" }))).toBe("local")
  })

  it("stays local on an unactivated deployment", async () => {
    expect(await modeWith(deploymentTenant({ licenseKeyEnc: null }))).toBe("local")
  })

  it("stays local before a deployment tenant exists", async () => {
    expect(await modeWith(null)).toBe("local")
  })

  it("stays local when the licence cannot be read (fails closed)", async () => {
    tenantReadError = new Error("database unavailable")
    expect(await modeWith(deploymentTenant())).toBe("local")
  })

  it("falls back to local on the next refresh after the licence lapses", async () => {
    expect(await modeWith(deploymentTenant())).toBe("oidc")
    tenantRows = [deploymentTenant({ licenseStatus: "expired" })]
    await IdentityProviderStore.refresh()
    expect(resolveAuthMode()).toBe("local")
  })
})

afterAll(() => {
  mock.restore()
})
