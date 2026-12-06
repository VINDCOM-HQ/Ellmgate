import { describe, expect, it } from "bun:test"
import {
  contextUsagePercent,
  formatContextUsageLabel,
  isCompactionSummaryContent,
  promptTokensFromUsage,
} from "./context-usage"

describe("context-usage", () => {
  it("counts prompt tokens as input plus cache tokens", () => {
    expect(
      promptTokensFromUsage({
        input: 1200,
        cacheRead: 300,
        cacheWrite: 50,
      }),
    ).toBe(1550)
  })

  it("formats usage label with percent and context limit", () => {
    expect(formatContextUsageLabel(64000, 128000)).toBe("50% · 128k")
  })

  it("caps usage percent at 100", () => {
    expect(contextUsagePercent(200000, 128000)).toBe(100)
  })

  it("detects compaction summary content", () => {
    expect(isCompactionSummaryContent("## Compaction Summary\n\n### Session goal")).toBe(true)
    expect(isCompactionSummaryContent("Hello")).toBe(false)
  })
})
