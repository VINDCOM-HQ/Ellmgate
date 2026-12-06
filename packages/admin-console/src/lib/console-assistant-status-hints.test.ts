import { describe, expect, it } from "bun:test"
import { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
import { buildConsoleAssistantSetupGuide } from "./console-assistant-status-hints"

describe("buildConsoleAssistantSetupGuide", () => {
  it("shows settings CTA for admin when not configured", () => {
    const guide = buildConsoleAssistantSetupGuide("not_configured", true)
    expect(guide.ctaHref).toBe("/console-assistant")
    expect(guide.steps.length).toBeGreaterThan(2)
  })

  it("hides admin CTAs for non-admin", () => {
    const guide = buildConsoleAssistantSetupGuide("not_configured", false)
    expect(guide.ctaLabel).toBeNull()
    expect(guide.secondaryCtaLabel).toBeNull()
  })

  it("gives every closed reason its own fixed title and summary", () => {
    const titles = AssistantApi.BlockReason.options.map((reason) => buildConsoleAssistantSetupGuide(reason, true).title)
    expect(new Set(titles).size).toBe(AssistantApi.BlockReason.options.length)
    for (const reason of AssistantApi.BlockReason.options) {
      expect(buildConsoleAssistantSetupGuide(reason, false).summary.length).toBeGreaterThan(0)
    }
  })
})
