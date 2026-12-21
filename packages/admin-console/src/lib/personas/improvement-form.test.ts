import { describe, expect, it } from "bun:test"
import { ImprovementTargeting } from "@vindcom/platform-core/schemas/improvement-targeting"
import { improvementForm, improvementProblem, improvementValue } from "./improvement-form"

const ROLE = "c1000000-0000-4000-8000-000000000001"

describe("improvement targeting form", () => {
  it("turns the loop off everywhere with null", () => {
    expect(improvementForm(null).enabled).toBe(false)
    expect(improvementValue(improvementForm(null))).toBeNull()
  })

  it("round-trips selected agents, lessons and an audience the server schema accepts", () => {
    const stored = { policy: { agents: ["build", "hr-helper"], lessons: true }, audience: { roleIds: [ROLE] } }
    const value = improvementValue(improvementForm(stored))
    expect(value).toEqual(stored)
    expect(ImprovementTargeting.Stored.safeParse(value).success).toBe(true)
  })

  it("sends all agents and leaves an empty audience out", () => {
    const value = improvementValue({ ...improvementForm(null), enabled: true })
    expect(value).toEqual({ policy: { agents: "all", lessons: false } })
  })

  it("asks for an agent when selected agents is empty", () => {
    const form = { ...improvementForm(null), enabled: true, allAgents: false }
    expect(improvementProblem(form)).toBe("Choose at least one agent, or choose all agents.")
    expect(improvementProblem({ ...form, agents: ["build"] })).toBeNull()
  })
})
