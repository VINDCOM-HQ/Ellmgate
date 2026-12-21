import { describe, expect, it } from "bun:test"
import { EngineBuiltInAgents } from "./engine-built-in-agents"
import { BuiltInAgents } from "#lib/built-in-agents.ts"

describe("EngineBuiltInAgents", () => {
  it("lists the seeded built-in rows, the engine-only built-ins and the five former console seeds", () => {
    expect(EngineBuiltInAgents.NAMES).toEqual([
      "build",
      "plan",
      "general",
      "explore",
      "spec",
      "harness",
      "orchestrator",
      "security-review",
      "code-review",
      "documentation",
      "test-writer",
    ])
  })

  it("matches the catalogue the console pages show, row for row", () => {
    expect([...BuiltInAgents.NAMES].sort()).toEqual([...EngineBuiltInAgents.NAMES].sort())
    expect(BuiltInAgents.ALL.filter((entry) => !entry.hasRow).map((entry) => entry.name).sort()).toEqual(
      [...EngineBuiltInAgents.WITHOUT_ROWS].sort(),
    )
    expect(BuiltInAgents.ALL.filter((entry) => entry.formerSeed).map((entry) => entry.name).sort()).toEqual(
      [...EngineBuiltInAgents.FORMER_SEEDS].sort(),
    )
  })

  it("keeps a former built-in as custom only when it is renamed off every built-in name", () => {
    expect(EngineBuiltInAgents.keptAsCustom({ formerBuiltIn: true }, "code-review-team")).toEqual({ formerBuiltIn: false })
    expect(EngineBuiltInAgents.keptAsCustom({ formerBuiltIn: true }, "spec")).toEqual({})
    expect(EngineBuiltInAgents.keptAsCustom({ formerBuiltIn: true }, undefined)).toEqual({})
    expect(EngineBuiltInAgents.keptAsCustom({ formerBuiltIn: false }, "other")).toEqual({})
  })

  it("reserves only the built-ins that have no console row", () => {
    expect(EngineBuiltInAgents.isReservedName("code-review")).toBe(true)
    expect(EngineBuiltInAgents.isReservedName("spec")).toBe(true)
    expect(EngineBuiltInAgents.isReservedName("build")).toBe(false)
    expect(EngineBuiltInAgents.isReservedName("reviewer")).toBe(false)
  })

  it("recognises every engine built-in and nothing else", () => {
    expect(EngineBuiltInAgents.isEngineBuiltIn("harness")).toBe(true)
    expect(EngineBuiltInAgents.isEngineBuiltIn("plan")).toBe(true)
    expect(EngineBuiltInAgents.isEngineBuiltIn("Code-Review")).toBe(false)
  })
})
