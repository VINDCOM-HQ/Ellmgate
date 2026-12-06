import { afterEach, describe, expect, it, mock } from "bun:test"
import { startTestClock, type TestClockHarness } from "@vindcom/admin-console-core/clock.test-support"
import { licenseRevision } from "./license-revision"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const DAY_MS = 86_400_000
const STORED = {
  licenseKeyEnc: "enc:key",
  tenantApiKeyEnc: "enc:api",
  licenseTier: "enterprise",
  licenseStatus: "active",
  licenseFeatures: {},
  licenseExpiresAt: new Date(Date.now() + DAY_MS),
  gracePeriodUntil: null,
  lastLicenseCheckAt: new Date(),
}

function chain() {
  const node: Record<string, unknown> = {
    then: (resolve: (value: unknown) => unknown) => Promise.resolve([STORED]).then(resolve),
  }
  node.from = () => node
  node.where = () => node
  node.limit = () => node
  return node
}

mock.module("#db", () => ({ db: () => ({ select: () => chain() }) }))

const { getEffectiveLicenseState } = await import("./license-enforcement")

describe("getEffectiveLicenseState on the console clock", () => {
  let clock: TestClockHarness | undefined

  afterEach(() => {
    clock?.restore()
    clock = undefined
  })

  it("moves a licence into its grace period when the console clock passes its expiry", async () => {
    const current = await getEffectiveLicenseState(TENANT)
    expect(current.revision).toBe(licenseRevision(STORED, Date.now()))
    clock = startTestClock()
    clock.setOffset(2 * DAY_MS)
    const moved = await getEffectiveLicenseState(TENANT)
    expect(moved.revision).not.toBe(current.revision)
    expect(moved.revision).toBe(licenseRevision(STORED, Date.now() + 2 * DAY_MS))
  })
})
