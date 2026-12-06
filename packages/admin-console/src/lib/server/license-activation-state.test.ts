import { describe, it, expect, mock, beforeEach, afterAll } from "bun:test"
import { startTestClock } from "@vindcom/admin-console-core/clock.test-support"
import { License } from "@vindcom/platform-core/schemas/license"

const events: string[] = []
const writes: Record<string, unknown>[] = []

mock.module("#db", () => ({
  db: () => ({
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: async () => {
          writes.push(values)
          events.push("update")
        },
      }),
    }),
  }),
}))

mock.module("#schema", () => ({ tenantTable: { id: "id" } }))

mock.module("#lib/server/identity-provider-licence-sync.ts", () => ({
  syncIdentityProviderWithLicence: async () => {
    events.push("sync")
  },
}))

mock.module("#lib/server/license-change.ts", () => ({
  announceLicenseChange: async (tenantId: string) => {
    events.push(`announce:${tenantId}`)
  },
}))

const {
  applyActivationServerLicenseState,
  applyActivationServerHeartbeatState,
  clearStoredLicenseState,
  markStoredLicenseSuspended,
} = await import("./license-activation-state")

describe("licence state writes re-evaluate the identity provider and announce the change", () => {
  beforeEach(() => {
    events.length = 0
    writes.length = 0
  })

  it("after applying an activation server licence state", async () => {
    await applyActivationServerLicenseState("t", {
      tier: "enterprise",
      status: "active",
      features: License.DEFAULT_FEATURES.enterprise,
      expiresAt: null,
      gracePeriodUntil: null,
    })
    expect(events).toEqual(["update", "sync", "announce:t"])
  })

  it("after a heartbeat changes the licence status", async () => {
    await applyActivationServerHeartbeatState("t", { status: "expired", gracePeriodUntil: null })
    expect(events).toEqual(["update", "sync", "announce:t"])
  })

  it("keeps stored features when a heartbeat carries none", async () => {
    await applyActivationServerHeartbeatState("t", { status: "grace_period", gracePeriodUntil: null })
    expect(writes[0]).toMatchObject({ licenseStatus: "grace_period" })
    expect(writes[0]).not.toHaveProperty("licenseFeatures")
  })

  it("marks the stored licence suspended without clearing credentials", async () => {
    await markStoredLicenseSuspended("t")
    expect(events).toEqual(["update", "sync", "announce:t"])
    expect(writes[0]).toMatchObject({ licenseStatus: "suspended", gracePeriodUntil: null })
    expect(writes[0]).not.toHaveProperty("tenantApiKeyEnc")
    expect(writes[0]).not.toHaveProperty("licenseKeyEnc")
  })

  it("after the stored licence is cleared", async () => {
    await clearStoredLicenseState("t")
    expect(events).toEqual(["update", "sync", "announce:t"])
  })
})

afterAll(() => {
  mock.restore()
})

describe("licence check stamps follow the console clock", () => {
  it("stamps lastLicenseCheckAt from the console clock on every licence write", async () => {
    const clock = startTestClock()
    const offset = 3 * 86_400_000
    clock.setOffset(offset)
    try {
      writes.length = 0
      const before = Date.now()
      await applyActivationServerHeartbeatState("t", { status: "active", gracePeriodUntil: null })
      await markStoredLicenseSuspended("t")
      await applyActivationServerLicenseState("t", {
        tier: "enterprise",
        status: "active",
        features: License.DEFAULT_FEATURES.enterprise,
        expiresAt: null,
        gracePeriodUntil: null,
      })
      const after = Date.now()
      const stamps = writes.map((values) => (values.lastLicenseCheckAt as Date).getTime())
      expect(stamps).toHaveLength(3)
      for (const stamp of stamps) {
        expect(stamp).toBeGreaterThanOrEqual(before + offset)
        expect(stamp).toBeLessThanOrEqual(after + offset)
      }
    } finally {
      clock.restore()
    }
  })
})

