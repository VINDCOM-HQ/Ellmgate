import { describe, expect, it } from "bun:test"
import { fleetUsageFromUserRows, usageForAgent } from "./agent-fleet-usage"
import { totalTokensFromRow } from "./utils/usage-metrics"

describe("fleetUsageFromUserRows", () => {
  it("attributes usage per user so every device row of that user shows the user's totals", () => {
    const usage = fleetUsageFromUserRows([
      {
        userId: "u1",
        inputTokens: "1000",
        outputTokens: "200",
        reasoningTokens: "150",
        cacheReadTokens: "900",
        costMicroCents: "5000",
      },
      { userId: "u2", inputTokens: 10, outputTokens: 5, costMicroCents: 7 },
    ])
    expect(usageForAgent(usage, { userId: "u1" })).toEqual({ tokens: 1200, cost: 5000 })
    expect(usageForAgent(usage, { userId: "u2" })).toEqual({ tokens: 15, cost: 7 })
    expect(usageForAgent(usage, { userId: "nobody" })).toEqual({ tokens: 0, cost: 0 })
    expect(usage.totalTokens).toBe(1215)
    expect(usage.totalCost).toBe(5007)
  })

  it("skips rows without a user and treats junk counts as zero", () => {
    const usage = fleetUsageFromUserRows([
      { userId: null, inputTokens: 5 },
      { userId: "u1", inputTokens: "x", outputTokens: 3 },
    ])
    expect(usage.totalTokens).toBe(3)
    expect([...usage.byUser.keys()]).toEqual(["u1"])
  })

  it("counts cache writes once, the same token total as the Usage page", () => {
    const row = {
      userId: "u1",
      inputTokens: 800,
      outputTokens: 300,
      reasoningTokens: 50,
      cacheReadTokens: 40,
      cacheWriteTokens: 10,
      costMicroCents: 0,
    }
    const usage = fleetUsageFromUserRows([row])
    expect(usage.totalTokens).toBe(totalTokensFromRow(row))
    expect(usageForAgent(usage, { userId: "u1" }).tokens).toBe(1110)
  })
})
