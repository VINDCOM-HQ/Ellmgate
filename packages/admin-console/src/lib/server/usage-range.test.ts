import { describe, expect, it } from "bun:test"
import { z } from "zod"
import { IsoDate, USAGE_REPORT_MAX_SPAN_DAYS, UsageRangeQuery, checkUsageRange } from "./usage-range"

describe("the shared usage range", () => {
  it("accepts a range of up to 366 days that runs forwards", () => {
    expect(UsageRangeQuery.safeParse({ from: "2026-01-01", to: "2026-01-01" }).success).toBe(true)
    expect(UsageRangeQuery.safeParse({ from: "2026-01-01", to: "2027-01-01" }).success).toBe(true)
    expect(USAGE_REPORT_MAX_SPAN_DAYS).toBe(366)
  })

  it("refuses a reversed, oversized or impossible range with issues on its fields", () => {
    const reversed = UsageRangeQuery.safeParse({ from: "2026-10-31", to: "2026-10-01" })
    expect(reversed.success).toBe(false)
    expect(reversed.error?.issues.map((issue) => issue.path.join("."))).toContain("to")
    const oversized = UsageRangeQuery.safeParse({ from: "2025-01-01", to: "2026-01-02" })
    expect(oversized.success).toBe(false)
    expect(oversized.error?.issues.map((issue) => issue.path.join("."))).toContain("to")
    const impossible = UsageRangeQuery.safeParse({ from: "2026-13-40", to: "2026-12-31" })
    expect(impossible.success).toBe(false)
    expect(impossible.error?.issues.map((issue) => issue.path.join("."))).toContain("from")
  })

  it("keeps the extra fields of a route", () => {
    const parsed = z.object({ from: IsoDate, to: IsoDate, extra: z.string() }).superRefine(checkUsageRange).safeParse({
      from: "2026-01-01",
      to: "2026-01-02",
      extra: "2026-01-03",
    })
    expect(parsed.success).toBe(true)
  })
})
