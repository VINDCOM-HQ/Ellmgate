import { describe, expect, it } from "bun:test"
import {
  buildUsageHealthSummary,
  computeErrorRatePercent,
  formatErrorRatePercent,
  formatLatencyMs,
} from "#lib/utils/usage-health-metrics.ts"

describe("usage-health-metrics", () => {
  it("computes error rate from gateway chat outcomes", () => {
    expect(computeErrorRatePercent({ total: 100, errors: 5, cancelled: 3 })).toBe(5)
    expect(computeErrorRatePercent({ total: 0, errors: 0, cancelled: 0 })).toBeNull()
  })

  it("builds summary with error rate", () => {
    const summary = buildUsageHealthSummary(420, { total: 50, errors: 2, cancelled: 1 })
    expect(summary.avgLatencyMs).toBe(420)
    expect(summary.errorRatePercent).toBe(4)
  })

  it("formats latency for display", () => {
    expect(formatLatencyMs(null)).toBe("—")
    expect(formatLatencyMs(250)).toBe("250ms")
    expect(formatLatencyMs(1500)).toBe("1.5s")
  })

  it("formats error rate for display", () => {
    expect(formatErrorRatePercent(null)).toBe("—")
    expect(formatErrorRatePercent(12.3)).toBe("12.3%")
  })
})
