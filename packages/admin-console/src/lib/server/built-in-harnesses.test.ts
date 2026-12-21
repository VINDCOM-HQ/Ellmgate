import { describe, expect, it } from "bun:test"
import { BuiltInHarnesses } from "./built-in-harnesses"
import { EngineBuiltInAgents } from "./engine-built-in-agents"
import { BuiltInHarnessView } from "#lib/built-in-harness-view.ts"

describe("BuiltInHarnesses", () => {
  it("reads the harness the engine ships for every built-in agent", () => {
    expect(BuiltInHarnesses.all().map((entry) => entry.name).sort()).toEqual([...EngineBuiltInAgents.NAMES].sort())
  })

  it("finds one built-in and nothing else", () => {
    expect(BuiltInHarnesses.find("code-review")?.harness.delegation?.mode).toBe("read_only")
    expect(BuiltInHarnesses.find("reviewer")).toBeUndefined()
  })

  it("offers the tool names the built-in harnesses use as the known tool catalogue", () => {
    const tools = BuiltInHarnesses.knownTools()
    for (const name of ["read", "grep", "bash", "task", "question"]) expect(tools).toContain(name)
    expect(tools).toEqual([...new Set(tools)].sort())
  })
})

describe("BuiltInHarnessView.facts", () => {
  it("summarises a harness in plain words", () => {
    const facts = BuiltInHarnessView.facts({
      version: 1,
      toolSet: ["read", "grep"],
      delegation: { targets: ["explore"], maxDepth: 1, maxParallel: 3, mode: "read_only", requireScope: false },
      skills: ["code-review"],
      limits: { maxSteps: 120, wallTimeMinutes: 45 },
    })
    expect(facts).toEqual([
      { label: "Tool set", value: "2 tools" },
      { label: "Delegation", value: "explore (read-only, 1 level below it, 3 of its own at once)" },
      { label: "Skills", value: "code-review" },
      { label: "Loop limits", value: "120 steps, 45 minutes" },
      { label: "Checks and triggers", value: "0 check scripts, 0 triggers" },
    ])
  })

  it("says what applies when a part is not set", () => {
    const facts = BuiltInHarnessView.facts({ version: 1 })
    expect(facts.map((fact) => fact.value)).toEqual([
      "Every tool policy allows",
      "Not set; the engine ceilings apply",
      "None",
      "Engine ceilings",
      "0 check scripts, 0 triggers",
    ])
  })
})
