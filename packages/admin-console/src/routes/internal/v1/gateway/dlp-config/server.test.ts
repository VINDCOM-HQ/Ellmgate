import { beforeEach, describe, expect, it, mock } from "bun:test"
import { License } from "@vindcom/platform-core/schemas/license"
import type { SecurityPoliciesLicence } from "@vindcom/platform-core/enterprise-contracts/security-policies"
import { ApiError } from "#lib/server/api-utils.ts"

const DISABLED = {
  pciProtection: { enabled: false, action: "redact", validateLuhn: true },
  piiProtection: { enabled: false, action: "redact" },
  termMasking: { enabled: false, terms: [] },
  customPatterns: [],
  secretScanning: { enabled: false, action: "redact" },
  injectionDetection: { enabled: false, action: "warn", sensitivity: "medium" },
  allowlist: [],
  canaryTokens: { enabled: false, action: "alert", plant: null, digests: [] },
}
const CANARY_ON = { enabled: true, action: "block", plant: null, digests: [] }
const MATERIAL = { ...CANARY_ON, plant: "egc_aaaaaaaaaaaaaaaaaaaaaaaaaa", digests: ["b".repeat(64)] }
let canaryEnabled = false
const materialRequests: unknown[] = []
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

const TENANT = "d3000000-0000-4000-8000-000000000003"
let serviceAuthorised = true
let editionPresent = false
let editionBroken = false
let databaseReads = 0
const served: SecurityPoliciesLicence[] = []

mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: () => {
    if (!serviceAuthorised) throw new ApiError(401, "unauthorized")
  },
}))
mock.module("#lib/server/gateway-tenant.ts", () => ({ gatewayDeploymentTenantId: async () => TENANT }))
mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => ({ features: License.DEFAULT_FEATURES.enterprise }),
}))
mock.module("#db", () => ({
  db: () => {
    databaseReads += 1
    return { select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }) }
  },
}))
const actualLoader = await import("#lib/server/enterprise/loaders/security-policies.ts")
mock.module("#lib/server/enterprise/loaders/security-policies.ts", () => ({
  ...actualLoader,
  loadOptionalSecurityPolicies: async () => {
    if (editionBroken) throw new ApiError(503, actualLoader.SECURITY_POLICIES_UNAVAILABLE_MESSAGE)
    if (!editionPresent) return null
    return {
      gatewayDlpConfig: (licence: SecurityPoliciesLicence) => {
        served.push(licence)
        return {
          ...DISABLED,
          allowlist: ["from-module.example"],
          ...(canaryEnabled ? { canaryTokens: CANARY_ON } : {}),
        }
      },
      gatewayCanaryTokens: async (tenantId: string, settings: unknown, sealer: unknown) => {
        materialRequests.push({ tenantId, settings, sealer: typeof sealer })
        return MATERIAL
      },
    }
  },
  loadSecurityPolicies: async () => {
    throw new EnterpriseEditionRequired()
  },
}))

const { GET } = await import("./+server")

const fetchConfig = () =>
  GET({
    request: new Request(`http://localhost/internal/v1/gateway/dlp-config`),
    params: { tenantId: TENANT },
  } as never)

describe("GET /internal/v1/gateway/dlp-config", () => {
  beforeEach(() => {
    serviceAuthorised = true
    editionPresent = false
    editionBroken = false
    databaseReads = 0
    served.length = 0
    canaryEnabled = false
    materialRequests.length = 0
  })

  it("rejects a caller that is not the gateway service", async () => {
    serviceAuthorised = false
    expect((await fetchConfig()).status).toBe(401)
  })

  it("serves the fully disabled config with 200 when the Enterprise module is absent", async () => {
    const response = await fetchConfig()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: DISABLED })
    expect(databaseReads).toBe(0)
  })

  it("serves the module's config for the tenant's licence when the Enterprise module is present", async () => {
    editionPresent = true
    const response = await fetchConfig()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: { ...DISABLED, allowlist: ["from-module.example"] } })
    expect(served).toEqual([{ features: License.DEFAULT_FEATURES.enterprise }])
    expect(databaseReads).toBe(1)
  })

  it("answers 503 and never the disabled config when the installed Enterprise module fails to load", async () => {
    editionBroken = true
    const response = await fetchConfig()
    expect(response.status).toBe(503)
    const body = await response.json()
    expect(body).not.toHaveProperty("secretScanning")
    expect(databaseReads).toBe(0)
  })

  it("never reads canary material while canary tokens are off", async () => {
    editionPresent = true
    await fetchConfig()
    expect(materialRequests).toEqual([])
  })

  it("serves the planted token and the digests to detect when canary tokens are on, never cached", async () => {
    editionPresent = true
    canaryEnabled = true
    const response = await fetchConfig()
    expect(response.status).toBe(200)
    expect((await response.json()).data.canaryTokens).toEqual(MATERIAL)
    expect(materialRequests).toEqual([{ tenantId: TENANT, settings: CANARY_ON, sealer: "object" }])
    expect(response.headers.get("cache-control")).toContain("no-store")
  })
})
