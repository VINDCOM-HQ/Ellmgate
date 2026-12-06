import { describe, expect, it } from "bun:test"
import { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"

const { BuiltInPersonaSeeds } = await import("./built-in-persona-seeds")

describe("BuiltInPersonaSeeds", () => {
  it("seeds every built-in primary agent the console and the engine treat as available", () => {
    expect(BuiltInPersonaSeeds.NAMES).toEqual(["build", "plan", "general", "explore"])
    for (const name of ManagedConfigV2.BuiltInPrimaryAgents) {
      const seed = BuiltInPersonaSeeds.seeds("t").find((entry) => entry.name === name)
      expect(seed).toMatchObject({ tenantId: "t", mode: "primary", enabled: true, hidden: false })
    }
  })

  it("seeds only names the shipped agent list knows", () => {
    for (const name of BuiltInPersonaSeeds.NAMES) {
      expect((ManagedConfigV2.BuiltInAgents as readonly string[]).includes(name)).toBe(true)
    }
  })

  it("recognises built-in names and nothing else", () => {
    expect(BuiltInPersonaSeeds.isBuiltIn("build")).toBe(true)
    expect(BuiltInPersonaSeeds.isBuiltIn("explore")).toBe(true)
    expect(BuiltInPersonaSeeds.isBuiltIn("coder")).toBe(false)
  })
})
