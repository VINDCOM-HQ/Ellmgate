import { describe, it, expect, mock, beforeEach, afterAll } from "bun:test"
import { License } from "@vindcom/platform-core/schemas/license"
import { buildFeatureAccessMap } from "@vindcom/platform-core/schemas/license-access"

type Ctx = {
  tier: License.Tier
  enforced: boolean
  licensed: boolean
  features: License.Features
}

let tenantError: Error | null = null
const logged: Array<{ level: string; message: string }> = []
let licenseError: Error | null = null
let ctx: Ctx = { tier: "community", enforced: false, licensed: false, features: { ...License.UNLICENSED_FEATURES } }
const lookedUp: string[] = []

mock.module("#lib/server/gateway-tenant.ts", () => ({
  configuredDeploymentTenant: async () => {
    if (tenantError) throw tenantError
    return { id: "deployment-tenant", idpDirectoryId: "d", entraDirectoryId: "e" }
  },
}))

mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    debug: (message: string) => logged.push({ level: "debug", message }),
    warn: (message: string) => logged.push({ level: "warn", message }),
    error: (message: string) => logged.push({ level: "error", message }),
    info: (message: string) => logged.push({ level: "info", message }),
  },
}))

const actualFeatures = await import("#lib/server/license-features.ts")
mock.module("#lib/server/license-features.ts", () => ({
  ...actualFeatures,
  getEffectiveLicenseContext: async (tenantId: string) => {
    lookedUp.push(tenantId)
    if (licenseError) throw licenseError
    return {
      ...ctx,
      status: "active",
      lastCheckAt: null,
      expiresAt: null,
      gracePeriodUntil: null,
      featureAccess: buildFeatureAccessMap(ctx),
    }
  },
}))

const {
  IDENTITY_PROVIDER_FEATURE,
  deploymentLicensesIdentityProvider,
  readIdentityProviderLicence,
  requireIdentityProviderLicence,
} = await import("./identity-provider-licence")
const { ApiError } = await import("#lib/server/api-utils.ts")

const COMMUNITY: Ctx = {
  tier: "community",
  enforced: false,
  licensed: true,
  features: License.DEFAULT_FEATURES.community,
}
const ENTERPRISE: Ctx = {
  tier: "enterprise",
  enforced: false,
  licensed: true,
  features: License.DEFAULT_FEATURES.enterprise,
}
const UNACTIVATED: Ctx = {
  tier: "community",
  enforced: false,
  licensed: false,
  features: { ...License.UNLICENSED_FEATURES },
}

describe("identity provider licence", () => {
  beforeEach(() => {
    tenantError = null
    licenseError = null
    lookedUp.length = 0
    logged.length = 0
    ctx = UNACTIVATED
  })

  it("gates on the oidcSso feature", () => {
    expect(IDENTITY_PROVIDER_FEATURE).toBe("oidcSso")
  })

  it("is licensed on an Enterprise deployment licence", async () => {
    ctx = ENTERPRISE
    expect(await deploymentLicensesIdentityProvider()).toBe(true)
    expect(lookedUp).toEqual(["deployment-tenant"])
    await expect(requireIdentityProviderLicence()).resolves.toBeUndefined()
  })

  it("is not licensed on a Community licence and the API gate answers the Enterprise 403", async () => {
    ctx = COMMUNITY
    expect(await deploymentLicensesIdentityProvider()).toBe(false)
    await expect(requireIdentityProviderLicence()).rejects.toMatchObject({
      status: 403,
      code: "license_required",
      message: "This feature requires an Enterprise license.",
      details: { requirement: "feature", feature: "oidcSso" },
    })
  })

  it("is not licensed on an unactivated deployment", async () => {
    ctx = UNACTIVATED
    expect(await deploymentLicensesIdentityProvider()).toBe(false)
  })

  it("fails closed with a warning when the licence cannot be read", async () => {
    licenseError = new Error("database unavailable")
    expect(await deploymentLicensesIdentityProvider()).toBe(false)
    expect(logged.map((entry) => entry.level)).toEqual(["warn"])
  })

  it("treats a fresh install with no deployment tenant as unlicensed without a warning", async () => {
    tenantError = new ApiError(503, "Deployment tenant is not configured")
    expect(await deploymentLicensesIdentityProvider()).toBe(false)
    expect(logged.map((entry) => entry.level)).toEqual(["debug"])
    expect(await readIdentityProviderLicence()).toBe(false)
  })

  it("lets the gateway read tell a failed licence read apart from a missing licence", async () => {
    ctx = COMMUNITY
    expect(await readIdentityProviderLicence()).toBe(false)
    ctx = ENTERPRISE
    expect(await readIdentityProviderLicence()).toBe(true)
    licenseError = new Error("database unavailable")
    await expect(readIdentityProviderLicence()).rejects.toThrow("database unavailable")
    licenseError = null
    tenantError = new Error("connection reset")
    await expect(readIdentityProviderLicence()).rejects.toThrow("connection reset")
  })
})

afterAll(() => {
  mock.restore()
})
