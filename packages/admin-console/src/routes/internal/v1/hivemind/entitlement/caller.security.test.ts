import { beforeEach, describe, expect, it, mock } from "bun:test"
import * as actualEnv from "#runtime-env"

const ENTITLEMENT_TOKEN = "entitlement-service-token-for-caller-tests"
const GATEWAY_TOKEN = "gateway-to-console-token-for-caller-tests"
const loads: string[] = []

mock.module("#runtime-env", () => ({
  ...actualEnv,
  env: () => ({ HIVEMIND_SERVICE_TOKEN: ENTITLEMENT_TOKEN, GATEWAY_TO_CONSOLE_TOKEN: GATEWAY_TOKEN }),
}))
mock.module("#lib/server/gateway-tenant.ts", () => ({
  gatewayDeploymentTenantId: async () => {
    loads.push("tenant")
    return "aaaaaaaa-0000-4000-8000-0000000000aa"
  },
}))
mock.module("#lib/server/internal-license-entitlement.ts", () => ({
  loadInternalLicenseEntitlement: async () => {
    loads.push("entitlement")
    return { status: "active", licensed: true, tier: "enterprise", expiresAt: null, entitlementToken: null }
  },
}))

const { GET } = await import("./+server")

function fetchEntitlement(headers: Record<string, string>) {
  const url = "http://localhost/internal/v1/hivemind/entitlement"
  return GET({ request: new Request(url, { headers }), url: new URL(url), params: {} } as never)
}

beforeEach(() => {
  loads.length = 0
})

describe("GET /internal/v1/hivemind/entitlement caller checks", () => {
  it("answers 401 with no credential", async () => {
    expect((await fetchEntitlement({})).status).toBe(401)
    expect(loads).toEqual([])
  })

  it("answers 401 to the gateway service token, which is the wrong caller type", async () => {
    expect((await fetchEntitlement({ authorization: `Bearer ${GATEWAY_TOKEN}` })).status).toBe(401)
    expect(loads).toEqual([])
  })

  it("answers 401 to a near-miss entitlement service token", async () => {
    expect((await fetchEntitlement({ authorization: `Bearer ${ENTITLEMENT_TOKEN}x` })).status).toBe(401)
    expect(loads).toEqual([])
  })

  it("serves the entitlement service caller", async () => {
    expect((await fetchEntitlement({ authorization: `Bearer ${ENTITLEMENT_TOKEN}` })).status).toBe(200)
    expect(loads).toEqual(["tenant", "entitlement"])
  })
})
