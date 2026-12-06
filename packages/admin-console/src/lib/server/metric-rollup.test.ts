import { describe, it, expect } from "bun:test"

import { rawMetricRetentionDays, shouldUseDailyRollup } from "./metric-rollup"

describe("metric-rollup", () => {
  it("uses daily rollup for ranges over 7 days", () => {
    const retained = rawMetricRetentionDays()
    expect(shouldUseDailyRollup(retained + 1)).toBe(true)
    expect(shouldUseDailyRollup(retained)).toBe(false)
  })
  it("validates retention configuration rather than interpreting invalid values as deletion windows", () => {
    expect(rawMetricRetentionDays("0")).toBe(7)
    expect(rawMetricRetentionDays("-4")).toBe(7)
    expect(rawMetricRetentionDays("NaN")).toBe(7)
    expect(rawMetricRetentionDays("30")).toBe(30)
  })
})
