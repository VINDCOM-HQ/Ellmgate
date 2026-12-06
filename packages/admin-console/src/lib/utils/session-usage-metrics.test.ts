import { describe, expect, it } from "bun:test"
import { formatCost, totalTokensFromRow } from "./usage-metrics.ts"

describe("session observability metrics alignment", () => {
  it("formats cost with micro-cents divisor used across usage dashboards", () => {
    expect(formatCost(144_000_000)).toBe("$1.44")
    expect(formatCost(144_000)).toBe("$0.00")
  })

  it("totals tokens the same way as the main usage dashboard and limits (input includes cache reads, output includes reasoning, cache writes counted once)", () => {
    expect(
      totalTokensFromRow({
        inputTokens: 800,
        outputTokens: 300,
        reasoningTokens: 50,
        cacheReadTokens: 40,
        cacheWriteTokens: 10,
      }),
    ).toBe(1110)
  })

  it("does not double count cache reads or reasoning", () => {
    expect(
      totalTokensFromRow({
        inputTokens: 800,
        outputTokens: 300,
        reasoningTokens: 50,
        cacheReadTokens: 40,
        cacheWriteTokens: 0,
      }),
    ).toBe(1100)
  })
})
