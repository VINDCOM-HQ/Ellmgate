import { describe, expect, it } from "bun:test"
import { ShadowAiTrends } from "./shadow-ai-trends"

describe("ShadowAiTrends", () => {
  it("accepts trends with empty remediation times and refuses bad week dates or negative counts", () => {
    const trends = {
      generatedAt: "2026-12-09T00:00:00.000Z",
      weeks: [{ weekStart: "2026-12-07", newComponents: 2, stillNeedingAction: 1 }],
      remediation: { windowDays: 90, remediated: 0, medianDays: null, p90Days: null },
      coverage: [
        { platform: "linux", devices: 1, findings: 1, enforced: 0, partial: 0, notEnforceable: 1, needsAction: 1 },
      ],
    }
    expect(ShadowAiTrends.Trends.safeParse(trends).success).toBe(true)
    expect(
      ShadowAiTrends.Trends.safeParse({ ...trends, weeks: [{ ...trends.weeks[0], weekStart: "7 Dec" }] }).success,
    ).toBe(false)
    expect(
      ShadowAiTrends.Trends.safeParse({ ...trends, weeks: [{ ...trends.weeks[0], newComponents: -1 }] }).success,
    ).toBe(false)
  })
})
