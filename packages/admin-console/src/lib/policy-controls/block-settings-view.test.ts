import { describe, expect, it } from "bun:test"
import { PolicyBlock } from "@vindcom/platform-core/schemas/policy-block"
import { BLOCK_SETTINGS_SCOPE, canEditBlockSettings, changedSettings, draftProblem, settingsFromApi } from "./block-settings-view"

describe("policy settings page view", () => {
  it("reads the API view and falls back to the defaults for anything it cannot trust", () => {
    const stored = { default: "continue", allowPolicyOverride: true, perTurnLimit: 4, perSessionLimit: 9 }
    expect(settingsFromApi({ data: { ...stored, updatedAt: "2026-12-09T00:00:00.000Z" } })).toEqual(stored)
    expect(settingsFromApi({ data: { ...stored, perTurnLimit: 40 } })).toEqual(PolicyBlock.DEFAULTS)
    expect(settingsFromApi(null)).toEqual(PolicyBlock.DEFAULTS)
  })

  it("sends only the fields that changed", () => {
    expect(changedSettings(PolicyBlock.DEFAULTS, { ...PolicyBlock.DEFAULTS, perSessionLimit: 7 })).toEqual({
      perSessionLimit: 7,
    })
    expect(changedSettings(PolicyBlock.DEFAULTS, PolicyBlock.DEFAULTS)).toEqual({})
  })

  it("flags limits outside 1 to 10 before saving", () => {
    expect(draftProblem({ ...PolicyBlock.DEFAULTS, perTurnLimit: 0 })).toBe("Choose a whole number from 1 to 10.")
    expect(draftProblem({ ...PolicyBlock.DEFAULTS, perSessionLimit: 2.5 })).toBe("Choose a whole number from 1 to 10.")
    expect(draftProblem(PolicyBlock.DEFAULTS)).toBeNull()
  })

  it("lets only the security managers edit", () => {
    expect(canEditBlockSettings({ manage_security: true })).toBe(true)
    expect(canEditBlockSettings({ view_configuration: true })).toBe(false)
    expect(canEditBlockSettings(undefined)).toBe(false)
  })

  it("says which apps the settings reach instead of every client", () => {
    expect(BLOCK_SETTINGS_SCOPE).toContain("Desktop, TUI and VS Code")
    expect(BLOCK_SETTINGS_SCOPE).toContain("web chat (WebUI)")
    expect(BLOCK_SETTINGS_SCOPE).toContain("Integrations cannot stop and ask a person")
    expect(BLOCK_SETTINGS_SCOPE).not.toContain("every client")
  })
})
