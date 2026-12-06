import { describe, expect, it, mock } from "bun:test"
import { License } from "@vindcom/platform-core/schemas/license"

const TENANT = "00000000-0000-4000-8000-0000000000a1"

mock.module("#lib/server/license-enforcement.ts", () => ({
  getEffectiveLicense: async () => ({
    tier: "community",
    status: "active",
    enforced: false,
    licensed: true,
    lastCheckAt: null,
    expiresAt: null,
    gracePeriodUntil: null,
  }),
}))

mock.module("#db", () => ({
  db: () => ({
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ licenseFeatures: null }] }) }) }),
  }),
}))

const { requireLicenseFeature } = await import("#lib/server/license-features.ts")

describe("requireLicenseFeature", () => {
  it("answers 403 license_required naming the missing feature", async () => {
    expect(License.DEFAULT_FEATURES.community.siemExport).toBe(false)
    await expect(requireLicenseFeature(TENANT, "siemExport")).rejects.toMatchObject({
      status: 403,
      code: "license_required",
      details: { requirement: "feature", feature: "siemExport" },
    })
  })

  it("passes a feature the licence carries", async () => {
    await expect(requireLicenseFeature(TENANT, "consoleAssistant")).resolves.toMatchObject({ licensed: true })
  })
})
