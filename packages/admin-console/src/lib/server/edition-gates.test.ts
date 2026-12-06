import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const DEPLOYMENT = "c1000000-0000-4000-8000-000000000001"
let granted = new Set<string>()
const checked: Array<{ tenantId: string; feature: string }> = []

mock.module("#lib/server/gateway-tenant.ts", () => ({
  configuredDeploymentTenant: async () => ({ id: DEPLOYMENT, idpDirectoryId: "dir", entraDirectoryId: "dir" }),
}))
mock.module("#lib/server/license-features.ts", () => ({
  requireLicenseFeature: async (tenantId: string, feature: string) => {
    checked.push({ tenantId, feature })
    if (!granted.has(feature)) throw new ApiError(403, "This feature requires an Enterprise license.")
    return { features: {} }
  },
  getEffectiveLicenseContext: async (tenantId: string) => ({ tenantId }),
  hasLicenseFeature: (_ctx: unknown, feature: string) => granted.has(feature),
}))

const gates = await import("./edition-gates")

describe("edition gates", () => {
  beforeEach(() => {
    granted = new Set()
    checked.length = 0
  })

  it("requireEvaluationsLicense throws the licence 403 without evaluations", async () => {
    const failure = await gates.requireEvaluationsLicense("t1").catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(ApiError)
    expect((failure as ApiError).status).toBe(403)
    expect(checked).toEqual([{ tenantId: "t1", feature: "evaluations" }])
  })

  it("requireDeploymentLicenseFeature checks the configured deployment tenant", async () => {
    granted.add("siemExport")
    expect(await gates.requireDeploymentLicenseFeature("siemExport")).toBe(DEPLOYMENT)
    expect(checked).toEqual([{ tenantId: DEPLOYMENT, feature: "siemExport" }])
    await expect(gates.requireDeploymentLicenseFeature("evaluations")).rejects.toBeInstanceOf(ApiError)
  })

  it("tenantHasLicenseFeature reports the effective licence", async () => {
    granted.add("evaluations")
    expect(await gates.tenantHasLicenseFeature("t1", "evaluations")).toBe(true)
    expect(await gates.tenantHasLicenseFeature("t1", "gatewayRequestLog")).toBe(false)
  })
})
