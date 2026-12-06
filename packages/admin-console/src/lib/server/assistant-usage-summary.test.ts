import { describe, expect, it } from "bun:test"
import { formatUsageCostUsd, enrichAssistantCostFields } from "./usage-cost"

describe("assistant usage summary cost presentation", () => {
  it("formats row costs the same way as the usage dashboard", () => {
    expect(formatUsageCostUsd(2_315_805)).toBe("$0.02")
    expect(formatUsageCostUsd(57_540)).toBe("$0.0006")
    expect(formatUsageCostUsd(273_870)).toBe("$0.0027")
  })

  it("formats session-scale costs that models previously misread as dollars", () => {
    const session = enrichAssistantCostFields({ costMicroCents: 4_923_250 })
    expect(session.costUsd).toBe("$0.05")
  })
})
