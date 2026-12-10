import { describe, expect, it } from "bun:test"
import { ManagedConfigSections } from "./managed-config-v2-sections"

const catalogue = {
  schemaVersion: 2,
  catalogueVersion: "2026.12.1",
  entries: [
    {
      id: "custom.mcp.acme.internal-tools",
      name: "Acme internal tools",
      vendor: "Acme",
      source: "mcp_server",
      match: { npm: ["@acme/internal-tools-mcp"] },
    },
  ],
}

describe("ManagedConfigSections.Extensions", () => {
  it("carries a delivered Shadow AI catalogue", () => {
    const parsed = ManagedConfigSections.Extensions.safeParse({ shadowAiCatalogue: catalogue })
    expect(parsed.error?.issues ?? []).toEqual([])
  })

  it("refuses a catalogue that does not pass the shared schema", () => {
    const broken = { ...catalogue, catalogueVersion: "latest" }
    expect(ManagedConfigSections.Extensions.safeParse({ shadowAiCatalogue: broken }).success).toBe(false)
  })

  it("carries any named extension section object unchanged", () => {
    const parsed = ManagedConfigSections.Extensions.safeParse({ exampleExtension: { enabled: true, labels: ["a"] } })
    expect(parsed.error?.issues ?? []).toEqual([])
    expect(parsed.data).toEqual({ exampleExtension: { enabled: true, labels: ["a"] } })
  })

  it("refuses an extension section that is not an object", () => {
    for (const section of [true, "on", ["enabled"], null, 1]) {
      expect(ManagedConfigSections.Extensions.safeParse({ exampleExtension: section }).success).toBe(false)
    }
  })

  it("refuses an extension section name outside the pattern", () => {
    for (const key of ["Example", "example-extension", "1example", `a${"b".repeat(64)}`, ""]) {
      expect(ManagedConfigSections.Extensions.safeParse({ [key]: {} }).success).toBe(false)
    }
    expect(ManagedConfigSections.Extensions.safeParse({ [`a${"b".repeat(63)}`]: {} }).success).toBe(true)
  })
})
