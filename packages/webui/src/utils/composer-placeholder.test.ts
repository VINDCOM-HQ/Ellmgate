import { describe, expect, it } from "bun:test"
import { composerPlaceholderForChat } from "./composer-placeholder"

describe("composerPlaceholderForChat", () => {
  it("uses offline copy when health is not ok", () => {
    expect(composerPlaceholderForChat(false, "build", [{ name: "build" }])).toBe("Connect to Ellmgate to chat…")
  })

  it("uses curated copy for known persona keys", () => {
    expect(composerPlaceholderForChat(true, "code-review", [{ name: "code-review" }])).toContain("review")
    expect(composerPlaceholderForChat(true, "code review", [{ name: "code review" }])).toContain("review")
  })

  it("uses Admin description when persona is unknown", () => {
    const agents = [{ name: "Custom Bot", description: "Helps with invoices." }]
    const p = composerPlaceholderForChat(true, "Custom Bot", agents)
    expect(p).toContain("invoices")
  })

  it("falls back to name when no description", () => {
    expect(composerPlaceholderForChat(true, "Custom Bot", [{ name: "Custom Bot" }])).toContain("Custom Bot")
  })
})
