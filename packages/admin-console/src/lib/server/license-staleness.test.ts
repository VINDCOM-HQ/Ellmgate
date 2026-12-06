import { afterEach, describe, expect, test } from "bun:test"
import { startTestClock, type TestClockHarness } from "@vindcom/admin-console-core/clock.test-support"
import { isLicenseCheckStale, STALENESS_THRESHOLD_MS } from "./license-staleness"

describe("isLicenseCheckStale", () => {
  const now = new Date("2026-02-23T12:00:00Z")

  test("treats missing last check as stale even when encrypted key is stored", () => {
    expect(
      isLicenseCheckStale({
        lastLicenseCheckAt: null,
        licenseKeyEnc: "enc:stored-key",
        now,
      }),
    ).toBe(true)
  })

  test("treats missing last check as stale without stored key", () => {
    expect(
      isLicenseCheckStale({
        lastLicenseCheckAt: null,
        licenseKeyEnc: null,
        now,
      }),
    ).toBe(true)
  })

  test("treats missing stored key as stale even when last check is recent", () => {
    expect(
      isLicenseCheckStale({
        lastLicenseCheckAt: new Date(now.getTime() - 60_000),
        licenseKeyEnc: null,
        now,
      }),
    ).toBe(true)
  })

  test("uses 48 hour threshold after last check", () => {
    const fresh = new Date(now.getTime() - STALENESS_THRESHOLD_MS + 60_000)
    const stale = new Date(now.getTime() - STALENESS_THRESHOLD_MS - 60_000)

    expect(
      isLicenseCheckStale({
        lastLicenseCheckAt: fresh,
        licenseKeyEnc: "enc:stored-key",
        now,
      }),
    ).toBe(false)

    expect(
      isLicenseCheckStale({
        lastLicenseCheckAt: stale,
        licenseKeyEnc: "enc:stored-key",
        now,
      }),
    ).toBe(true)
  })
})

describe("isLicenseCheckStale on the console clock", () => {
  let clock: TestClockHarness | undefined

  afterEach(() => {
    clock?.restore()
    clock = undefined
  })

  test("goes stale once the console clock moves past the threshold, with no time given", () => {
    const lastLicenseCheckAt = new Date()
    expect(isLicenseCheckStale({ lastLicenseCheckAt, licenseKeyEnc: "enc:stored-key" })).toBe(false)
    clock = startTestClock()
    clock.setOffset(STALENESS_THRESHOLD_MS + 60_000)
    expect(isLicenseCheckStale({ lastLicenseCheckAt, licenseKeyEnc: "enc:stored-key" })).toBe(true)
  })
})

