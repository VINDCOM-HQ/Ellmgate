import { describe, expect, it } from "bun:test"
import { compareTimestamps, timestampMillis, timestampOf } from "./timestamp.js"

describe("engine timestamps", () => {
  it("reads an RFC 3339 UTC string as epoch milliseconds", () => {
    expect(timestampMillis("2026-11-17T01:30:00.250Z")).toBe(Date.UTC(2026, 10, 17, 1, 30, 0, 250))
  })

  it("reads a missing or malformed value as zero", () => {
    expect(timestampMillis(undefined)).toBe(0)
    expect(timestampMillis("not a time")).toBe(0)
  })

  it("writes epoch milliseconds as an RFC 3339 UTC string", () => {
    expect(timestampOf(Date.UTC(2026, 10, 17, 1, 30))).toBe("2026-11-17T01:30:00.000Z")
  })

  it("orders by instant, not by text", () => {
    expect(compareTimestamps("2026-11-17T01:30:00Z", "2026-11-17T01:30:00.500Z")).toBeLessThan(0)
    expect(compareTimestamps("2026-11-17T01:30:01.000Z", "2026-11-17T01:30:00.500Z")).toBeGreaterThan(0)
    expect(compareTimestamps("2026-11-17T01:30:00Z", "2026-11-17T01:30:00.000Z")).toBe(0)
  })
})
