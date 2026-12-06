import { describe, expect, it } from "bun:test"
import { excludePersonaNames, filterSelectableAgentPersonas, isSelectableAgentPersona } from "./selectable-personas"

describe("isSelectableAgentPersona", () => {
  it("accepts enabled primary and all modes", () => {
    expect(isSelectableAgentPersona({ name: "a", mode: "primary", hidden: false, enabled: true })).toBe(true)
    expect(isSelectableAgentPersona({ name: "b", mode: "all", hidden: false, enabled: true })).toBe(true)
  })

  it("rejects subagents, hidden, and disabled personas", () => {
    expect(isSelectableAgentPersona({ name: "a", mode: "subagent", hidden: false, enabled: true })).toBe(false)
    expect(isSelectableAgentPersona({ name: "b", mode: "primary", hidden: true, enabled: true })).toBe(false)
    expect(isSelectableAgentPersona({ name: "c", mode: "primary", hidden: false, enabled: false })).toBe(false)
  })
})

describe("excludePersonaNames", () => {
  it("returns all rows when exclude set is empty or absent", () => {
    const rows = [{ name: "general" }, { name: "ellmgate-ai" }]
    expect(excludePersonaNames(rows, null).map((r) => r.name)).toEqual(["general", "ellmgate-ai"])
    expect(excludePersonaNames(rows, undefined).map((r) => r.name)).toEqual(["general", "ellmgate-ai"])
    expect(excludePersonaNames(rows, new Set()).map((r) => r.name)).toEqual(["general", "ellmgate-ai"])
  })

  it("drops rows whose names are in the exclude set", () => {
    const rows = [{ name: "general" }, { name: "ellmgate-ai" }, { name: "plan" }]
    expect(excludePersonaNames(rows, new Set(["ellmgate-ai"])).map((r) => r.name)).toEqual(["general", "plan"])
  })
})

describe("filterSelectableAgentPersonas", () => {
  it("returns sorted primary-facing personas only", () => {
    const rows = [
      { name: "plan", mode: "all", hidden: false, enabled: true },
      { name: "general", mode: "primary", hidden: false, enabled: true },
      { name: "explore", mode: "subagent", hidden: false, enabled: true },
    ]
    expect(filterSelectableAgentPersonas(rows).map((r) => r.name)).toEqual(["general", "plan"])
  })

  it("excludes console-assistant persona even when enabled and visible", () => {
    const rows = [
      { name: "ellmgate-ai", mode: "primary", hidden: false, enabled: true },
      { name: "general", mode: "primary", hidden: false, enabled: true },
    ]
    expect(filterSelectableAgentPersonas(rows, new Set(["ellmgate-ai"])).map((r) => r.name)).toEqual(["general"])
  })
})
