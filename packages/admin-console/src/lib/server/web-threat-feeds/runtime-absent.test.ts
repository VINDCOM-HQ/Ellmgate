import { beforeEach, describe, expect, mock, test } from "bun:test"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

const TENANT = "11110000-0000-4000-8000-000000000001"
const SHA = "a".repeat(64)
const loads: string[] = []
const logged: Array<{ event: string; fields: unknown }> = []
let licensed = true

mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => ({ features: { webThreatFeeds: licensed } }),
  hasLicenseFeature: () => licensed,
}))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    error: (event: string, fields: unknown) => logged.push({ event, fields }),
    warn: () => {},
    info: () => {},
    debug: () => {},
  },
}))
mock.module("#lib/server/web-category-bundle.ts", () => ({ loadWebCategoryBundle: async () => ({ safetyNet: null }) }))
mock.module("#lib/server/config-publisher.ts", () => ({ ConfigPublisher: { publishConfigChanged: () => {} } }))
mock.module("#lib/server/integration-access-key.ts", () => ({
  resolveConfiguredIntegrationTenantId: async () => TENANT,
}))
mock.module("#lib/server/enterprise/loaders/web-threat-feeds.ts", () => ({
  loadWebThreatFeedsFactory: async () => {
    loads.push("attempt")
    throw new EnterpriseEditionRequired({ cause: new Error("Cannot find module '/srv/premium/threat-feeds/index.ts'") })
  },
}))

const runtime = await import("./runtime")

beforeEach(() => {
  licensed = true
  loads.length = 0
  logged.length = 0
})

describe("threat feed runtime shell when the Enterprise module cannot load", () => {
  test("a licensed tenant gets a 503 rather than a web policy silently missing the threat feed blocklist", async () => {
    const unavailable = { status: 503, message: runtime.THREAT_FEED_UNAVAILABLE_MESSAGE }
    await expect(runtime.threatFeedPackRef(TENANT, true)).rejects.toMatchObject(unavailable)
    await expect(runtime.tenantThreatFeedPackBytes(TENANT, SHA)).rejects.toMatchObject(unavailable)
    await expect(runtime.deploymentThreatFeedPackBytes(SHA)).rejects.toMatchObject(unavailable)
    await expect(runtime.activeThreatFeedPack(TENANT)).rejects.toMatchObject(unavailable)
    expect(loads.length).toBe(4)
  })

  test("the 503 log names only the error class, never the module path", async () => {
    await expect(runtime.threatFeedPackRef(TENANT, true)).rejects.toMatchObject({ status: 503 })
    expect(logged).toEqual([
      {
        event: "threat feed module unavailable for a licensed tenant",
        fields: { errorName: "EnterpriseEditionRequired" },
      },
    ])
    expect(JSON.stringify(logged)).not.toMatch(/[\/]|Cannot find module/)
  })

  test("an unlicensed tenant gets null and never touches the module", async () => {
    licensed = false
    expect(await runtime.threatFeedPackRef(TENANT, false)).toBeNull()
    expect(await runtime.tenantThreatFeedPackBytes(TENANT, SHA)).toBeNull()
    expect(await runtime.deploymentThreatFeedPackBytes(SHA)).toBeNull()
    expect(await runtime.activeThreatFeedPack(TENANT)).toBeNull()
    expect(loads).toEqual([])
  })

  test("the admin API surfaces the edition refusal", async () => {
    await expect(runtime.loadThreatFeeds()).rejects.toBeInstanceOf(EnterpriseEditionRequired)
    expect(loads.length).toBeGreaterThan(0)
  })
})
