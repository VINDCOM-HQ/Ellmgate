import { describe, expect, it } from "bun:test"
import {
  isoDateOnly,
  normalizeUsageToolInput,
  resolveUsageDateRange,
  usageToolInputSchema,
} from "./assistant-usage-input"

describe("resolveUsageDateRange", () => {
  it("defaults to last 30 days ending today when dates omitted", () => {
    const today = isoDateOnly(new Date())
    const range = resolveUsageDateRange({})
    expect(range.to).toBe(today)
    const fromDate = new Date(`${range.from}T00:00:00.000Z`)
    const toDate = new Date(`${range.to}T00:00:00.000Z`)
    const daySpan = Math.round((toDate.getTime() - fromDate.getTime()) / 86_400_000) + 1
    expect(daySpan).toBe(30)
  })

  it("honors explicit from and to", () => {
    expect(resolveUsageDateRange({ from: "2025-06-01", to: "2025-06-19" })).toEqual({
      from: "2025-06-01",
      to: "2025-06-19",
    })
  })

  it("uses days when only to is provided", () => {
    const range = resolveUsageDateRange({ to: "2025-06-19", days: 7 })
    expect(range).toEqual({ from: "2025-06-13", to: "2025-06-19" })
  })
})

describe("usageToolInputSchema", () => {
  it("accepts empty input with defaults", () => {
    const parsed = usageToolInputSchema.parse({})
    expect(parsed.groupBy).toBe("day")
    expect(resolveUsageDateRange(parsed).to).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it("ignores invalid date strings and falls back to the default range", () => {
    const result = usageToolInputSchema.safeParse({ from: "last 30 days" })
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.from).toBeUndefined()
    expect(resolveUsageDateRange(result.data).to).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it("accepts null date fields from model tool calls", () => {
    const result = usageToolInputSchema.safeParse({ from: null, to: null, days: 30 })
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data).toEqual({ days: 30, groupBy: "day" })
  })

  it("maps common groupBy aliases", () => {
    const result = usageToolInputSchema.safeParse({ groupBy: "daily" })
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.groupBy).toBe("day")
  })

  it("coerces numeric days provided as strings", () => {
    const result = usageToolInputSchema.safeParse({ days: "14" })
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.days).toBe(14)
  })
})

describe("normalizeUsageToolInput", () => {
  it("drops unknown fields", () => {
    expect(normalizeUsageToolInput({ period: "30 days", range: "last month" })).toEqual({})
  })
})
