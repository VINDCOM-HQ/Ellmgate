import { describe, it, expect } from "bun:test"
import { AgentPersona } from "./agent-persona"

const baseRow: AgentPersona.Info = {
  id: "00000000-0000-0000-0000-000000000000",
  tenantId: "00000000-0000-0000-0000-000000000001",
  name: "sec-review",
  description: "Reviews code for security issues",
  specialty: "security-review",
  mode: "subagent",
  prompt: "You review code for security vulnerabilities.",
  hidden: false,
  modelStrategy: "inherit",
  routingRules: [],
  permission: {},
  enabled: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
}

describe("AgentPersona specialty", () => {
  it("carries specialty through to the managed shape sent to agents", () => {
    expect(AgentPersona.toManaged(baseRow).specialty).toBe("security-review")
  })

  it("leaves specialty undefined in the managed shape when the persona has none", () => {
    expect(AgentPersona.toManaged({ ...baseRow, specialty: undefined }).specialty).toBeUndefined()
  })
})

describe("AgentPersona.Specialty", () => {
  it("accepts a specialty up to 128 characters", () => {
    expect(AgentPersona.Specialty.parse("security-review")).toBe("security-review")
    expect(AgentPersona.Specialty.parse("s".repeat(128))).toHaveLength(128)
  })

  it.each([
    ["an over-long specialty", "s".repeat(129)],
    ["a numeric specialty", 7],
    ["a list", ["security"]],
  ])("rejects %s", (_label, input) => {
    expect(AgentPersona.Specialty.safeParse(input).success).toBe(false)
  })
})
