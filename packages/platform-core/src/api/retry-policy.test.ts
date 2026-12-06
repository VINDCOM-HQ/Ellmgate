import { describe, expect, it } from "bun:test"
import { RETRY_AFTER_CAP_MS, cappedRetryAfterMs, exponentialBackoffMs, parseRetryAfterMs } from "./retry-policy"

const NOW = Date.parse("2026-11-17T01:30:00Z")

describe("Retry-After", () => {
  it("reads delta-seconds and HTTP-dates", () => {
    expect(parseRetryAfterMs("30", NOW)).toBe(30_000)
    expect(parseRetryAfterMs("Tue, 17 Nov 2026 01:31:00 GMT", NOW)).toBe(60_000)
    expect(parseRetryAfterMs("soon", NOW)).toBeNull()
    expect(parseRetryAfterMs(null, NOW)).toBeNull()
  })

  it("caps the wait at one hour and treats a past date as now", () => {
    expect(RETRY_AFTER_CAP_MS).toBe(3_600_000)
    expect(cappedRetryAfterMs("86400", NOW)).toBe(RETRY_AFTER_CAP_MS)
    expect(cappedRetryAfterMs("Wed, 18 Nov 2026 01:30:00 GMT", NOW)).toBe(RETRY_AFTER_CAP_MS)
    expect(cappedRetryAfterMs("Mon, 16 Nov 2026 01:30:00 GMT", NOW)).toBe(0)
    expect(cappedRetryAfterMs("120", NOW)).toBe(120_000)
    expect(cappedRetryAfterMs(undefined, NOW)).toBeNull()
  })
})

describe("exponentialBackoffMs", () => {
  it("doubles from the base and stays within twenty per cent either side", () => {
    expect(exponentialBackoffMs(1, 1_000, 60_000, () => 0.5)).toBe(1_000)
    expect(exponentialBackoffMs(3, 1_000, 60_000, () => 0.5)).toBe(4_000)
    expect(exponentialBackoffMs(3, 1_000, 60_000, () => 0)).toBe(3_200)
    expect(exponentialBackoffMs(3, 1_000, 60_000, () => 1)).toBe(4_800)
  })

  it("never exceeds the cap and is zero without a base", () => {
    expect(exponentialBackoffMs(10, 1_000, 5_000, () => 1)).toBe(5_000)
    expect(exponentialBackoffMs(2, 0, 5_000)).toBe(0)
  })

  it("spreads waits by default", () => {
    const waits = new Set(Array.from({ length: 40 }, () => exponentialBackoffMs(4, 1_000, 60_000)))
    expect(waits.size).toBeGreaterThan(1)
    for (const wait of waits) {
      expect(wait).toBeGreaterThanOrEqual(6_400)
      expect(wait).toBeLessThanOrEqual(9_600)
    }
  })
})
