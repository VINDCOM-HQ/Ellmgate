import { describe, it, expect } from "bun:test"
import { calculateCostMicroCents, enrichAssistantCostFields, formatUsageCostUsd, microCentsToUsd } from "./usage-cost"

describe("usage-cost", () => {
  it("converts micro-cents to USD using the dashboard divisor", () => {
    expect(microCentsToUsd(2_315_805)).toBeCloseTo(0.02315805)
    expect(formatUsageCostUsd(2_315_805)).toBe("$0.02")
    expect(formatUsageCostUsd(144_000_000)).toBe("$1.44")
    expect(formatUsageCostUsd(492_325)).toBe("$0.0049")
  })

  it("enriches assistant tool rows with costUsd", () => {
    const enriched = enrichAssistantCostFields({
      sessionId: "abc",
      cost_micro_cents: 492_325,
    })
    expect(enriched.costMicroCents).toBe(492_325)
    expect(enriched.costUsd).toBe("$0.0049")
  })

  it("returns zero when pricing is not configured", () => {
    expect(calculateCostMicroCents(null, 10_000, 5_000)).toBe(0)
    expect(calculateCostMicroCents(undefined, 10_000, 5_000)).toBe(0)
  })

  it("calculates input and output cost from per-million rates", () => {
    const cost = calculateCostMicroCents({ inputPerMillion: 3, outputPerMillion: 15 }, 1_000_000, 500_000)
    expect(cost).toBe(1_050_000_000)
  })

  it("supports legacy input/output pricing keys", () => {
    const cost = calculateCostMicroCents({ input: 2, output: 8 }, 1_000_000, 0)
    expect(cost).toBe(200_000_000)
  })

  it("charges cache reads at the cache rate only, never also at the input rate", () => {
    const cost = calculateCostMicroCents(
      { inputPerMillion: 10, outputPerMillion: 0, cacheReadPerMillion: 1, cacheWritePerMillion: 0 },
      1_000_000,
      0,
      800_000,
      0,
    )
    expect(cost).toBe(200_000_000 + 80_000_000)
  })

  it("includes cache read and write token costs", () => {
    const cost = calculateCostMicroCents(
      {
        inputPerMillion: 0,
        outputPerMillion: 0,
        cacheReadPerMillion: 1,
        cacheWritePerMillion: 4,
      },
      0,
      0,
      1_000_000,
      250_000,
    )
    expect(cost).toBe(200_000_000)
  })
})
