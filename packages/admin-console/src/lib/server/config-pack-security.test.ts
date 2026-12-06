import { describe, expect, it } from "bun:test"
import { SecurityConfig } from "@vindcom/platform-core/schemas/security-config"
import { packSecuritySettings } from "./config-pack-tables"

const ROW_STAMPS = {
  id: "7d3b2a1c-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
  tenantId: "1aa329c6-6eb3-4b6e-b8ac-8008f6fc2ec7",
  createdAt: "2026-11-30T00:00:00.000Z",
  updatedAt: "2026-11-30T00:00:00.000Z",
}

describe("security settings imported from a config pack", () => {
  it("fills every nested setting the pack leaves out with its default, so device config can still be built", () => {
    const settings = packSecuritySettings({ enabled: true })
    expect(settings.termMasking).toEqual({ enabled: false, terms: [] })
    expect(settings.secretScanning).toEqual(SecurityConfig.DEFAULTS.secretScanning)
    expect(settings.injectionDetection).toEqual(SecurityConfig.DEFAULTS.injectionDetection)
    expect(settings.canaryTokens).toEqual({ enabled: false })
    expect(settings.pciProtection).toEqual(SecurityConfig.DEFAULTS.pciProtection)
    expect(settings.piiProtection).toEqual(SecurityConfig.DEFAULTS.piiProtection)
    const managed = SecurityConfig.toManaged(
      SecurityConfig.Info.parse({
        ...ROW_STAMPS,
        ...settings,
        customPatterns: [],
        allowlist: [],
        shadowAiDiscovery: {},
      }),
    )
    expect(managed.termMasking).toEqual({ enabled: false, terms: [] })
  })

  it("keeps a term masking switch that names no terms, with no terms", () => {
    expect(packSecuritySettings({ termMasking: { enabled: true } }).termMasking).toEqual({ enabled: true, terms: [] })
  })

  it("keeps what the pack sets", () => {
    const settings = packSecuritySettings({
      secretScanning: { enabled: false, action: "block" },
      termMasking: {
        enabled: true,
        terms: [
          {
            id: "5c2f8d3b-0e4a-4f6b-9c7d-8e9f0a1b2c33",
            term: "Project Kestrel",
            replacement: "[MASKED]",
            caseSensitive: false,
          },
        ],
      },
    })
    expect(settings.secretScanning).toEqual({ enabled: false, action: "block" })
    expect(settings.termMasking.terms.map((term) => term.term)).toEqual(["Project Kestrel"])
  })

  it("refuses a nested setting with the wrong shape instead of storing it", () => {
    expect(() => packSecuritySettings({ termMasking: { enabled: "yes" } })).toThrow("Invalid security settings")
    expect(() => packSecuritySettings({ secretScanning: { action: "shout" } })).toThrow("Invalid security settings")
  })
})
