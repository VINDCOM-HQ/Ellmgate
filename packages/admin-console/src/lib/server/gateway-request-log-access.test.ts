import { beforeEach, describe, expect, it, mock } from "bun:test"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

const state = { licensed: true, editionInstalled: true, loaderCalls: 0 }
const fakeModule = { writeGatewayRequestLog: async () => null, readGatewayRequestLogAggregate: async () => null }

mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => ({ features: {} }),
  getFeatureAccess: () => (state.licensed ? "available" : "needs_enterprise"),
  featureAccessMessage: (access: string) =>
    access === "available" ? null : "This feature requires an Enterprise licence with the gateway request log",
}))

const actualLoader = await import("#lib/server/enterprise-loader.ts")

mock.module("#lib/server/enterprise-loader.ts", () => ({
  ...actualLoader,
  loadGatewayRequestLog: async () => {
    state.loaderCalls += 1
    if (!state.editionInstalled) throw new EnterpriseEditionRequired()
    return fakeModule
  },
}))

const { GatewayRequestLogLicenceRequired, requireGatewayRequestLog } = await import("./gateway-request-log-access")

beforeEach(() => {
  state.licensed = true
  state.editionInstalled = true
  state.loaderCalls = 0
})

describe("requireGatewayRequestLog", () => {
  it("returns the Enterprise module with the licence and the package", async () => {
    expect(await requireGatewayRequestLog("tenant-1")).toBe(fakeModule)
  })

  it("refuses with the licence 403 before touching the package", async () => {
    state.licensed = false
    state.editionInstalled = false
    const error = await requireGatewayRequestLog("tenant-1").catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(GatewayRequestLogLicenceRequired)
    expect((error as { status: number }).status).toBe(403)
    expect((error as { code: string }).code).toBe("license_required")
    expect((error as { details: unknown }).details).toEqual({ requirement: "feature", feature: "gatewayRequestLog" })
    expect(state.loaderCalls).toBe(0)
  })

  it("refuses with license_required when licensed but the package is absent", async () => {
    state.editionInstalled = false
    const error = await requireGatewayRequestLog("tenant-1").catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(EnterpriseEditionRequired)
    expect((error as { code: string }).code).toBe("license_required")
  })
})
