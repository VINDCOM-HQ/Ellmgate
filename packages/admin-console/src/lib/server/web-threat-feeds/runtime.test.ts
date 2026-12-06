import { beforeEach, describe, expect, mock, test } from "bun:test"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

const TENANT = "11110000-0000-4000-8000-000000000001"
const FEED_SHA = "c".repeat(64)
const FEED_PACK = new Uint8Array([69, 71, 67, 80, 2])

let licenceFails = false
let licensed = true
let tenantLookupFails = false
let editionPresent = true
const packLookups: string[] = []
const logged: string[] = []

mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => {
    if (licenceFails) throw new Error("licence database unreachable")
    return { features: { webThreatFeeds: licensed } }
  },
  hasLicenseFeature: (context: { features: Record<string, boolean> }, feature: string) =>
    context.features[feature] === true,
}))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: { error: (event: string) => logged.push(event), warn: () => {}, info: () => {}, debug: () => {} },
}))
mock.module("#lib/server/web-category-bundle.ts", () => ({ loadWebCategoryBundle: async () => ({ safetyNet: null }) }))
mock.module("#lib/server/config-publisher.ts", () => ({ ConfigPublisher: { publishConfigChanged: () => {} } }))
mock.module("#lib/server/integration-access-key.ts", () => ({
  resolveConfiguredIntegrationTenantId: async () => {
    if (tenantLookupFails) throw new Error("configured deployment tenant is unavailable")
    return TENANT
  },
}))
mock.module("#lib/server/enterprise/loaders/web-threat-feeds.ts", () => ({
  loadWebThreatFeedsFactory: async () => {
    if (!editionPresent) throw new EnterpriseEditionRequired()
    return () => ({
      packRef: async () => ({ sha256: "a".repeat(64), entryCount: 3, updatedAt: "2026-09-28T00:00:00.000Z" }),
      combinedPackBytes: async (sha256: string) => {
        packLookups.push(sha256)
        return sha256 === FEED_SHA ? FEED_PACK : null
      },
    })
  },
}))

const { THREAT_FEED_UNAVAILABLE_MESSAGE, deploymentThreatFeedPackBytes, threatFeedPackRef, threatFeedsLicensed } =
  await import("./runtime")

beforeEach(() => {
  licenceFails = false
  licensed = true
  tenantLookupFails = false
  editionPresent = true
  logged.length = 0
  packLookups.length = 0
})

describe("threat feed runtime shell", () => {
  test("reports the licence and active pack when both can be read", async () => {
    expect(await threatFeedsLicensed(TENANT)).toBe(true)
    expect(await threatFeedPackRef(TENANT, true)).toEqual({
      sha256: "a".repeat(64),
      entryCount: 3,
      updatedAt: "2026-09-28T00:00:00.000Z",
    })
    expect(await threatFeedPackRef(TENANT, false)).toBeNull()
  })

  test("a licence lookup failure is a 503, never a silent 'not licensed'", async () => {
    licenceFails = true
    await expect(threatFeedsLicensed(TENANT)).rejects.toMatchObject({
      status: 503,
      message: THREAT_FEED_UNAVAILABLE_MESSAGE,
    })
    expect(logged).toEqual(["threat feed licence lookup failed"])
  })

  test("the gateway pack lookup serves a threat feed pack while the deployment tenant holds the licence", async () => {
    expect(await deploymentThreatFeedPackBytes(FEED_SHA)).toEqual(FEED_PACK)
    expect(packLookups).toEqual([FEED_SHA])
  })

  test("the gateway pack lookup serves nothing once the deployment tenant drops to Community", async () => {
    licensed = false
    expect(await deploymentThreatFeedPackBytes(FEED_SHA)).toBeNull()
    expect(packLookups).toEqual([])
  })

  test("the gateway pack lookup fails closed with a 503 when the deployment tenant cannot be found", async () => {
    tenantLookupFails = true
    await expect(deploymentThreatFeedPackBytes(FEED_SHA)).rejects.toMatchObject({ status: 503 })
    expect(logged).toEqual(["threat feed deployment tenant lookup failed"])
  })
})
