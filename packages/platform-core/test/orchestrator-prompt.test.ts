import { describe, expect, it } from "bun:test"

import { EnterpriseAgents } from "../src/agents/enterprise-agents"

describe("orchestrator prompt", () => {
  it("includes delegation discipline for single-pass multi-deliverable requests", () => {
    const prompt = EnterpriseAgents.getOrchestratorAgent().prompt
    expect(prompt).toContain("## Delegation Discipline")
    expect(prompt).toContain("at most once")
    expect(prompt).toContain("## Multi-Deliverable Requests")
    expect(prompt).toContain("exactly once")
  })

  it("carries no HiveMind tool guidance in the Community prompt", () => {
    const prompt = EnterpriseAgents.getOrchestratorAgent().prompt
    expect(prompt).not.toContain("Collective Intelligence")
    expect(prompt).not.toContain("neuralMapFocus")
    expect(prompt.toLowerCase()).not.toMatch(/hive[ _-]?mind/)
  })
})
