import { describe, expect, it } from "bun:test"
import {
  assessPersonaForConsoleAssistant,
  eligibilityLabel,
  type ConsoleAssistantPersonaInput,
} from "./console-assistant-eligibility"

const basePersona = (overrides: Partial<ConsoleAssistantPersonaInput> = {}): ConsoleAssistantPersonaInput => ({
  name: "helper",
  mode: "primary",
  enabled: true,
  modelStrategy: "fixed",
  ...overrides,
})

describe("assessPersonaForConsoleAssistant", () => {
  it("returns eligible for enabled primary persona with fixed model", () => {
    expect(assessPersonaForConsoleAssistant(basePersona())).toBe("eligible")
  })

  it("returns eligible for routed model strategy", () => {
    expect(assessPersonaForConsoleAssistant(basePersona({ modelStrategy: "routed" }))).toBe("eligible")
  })

  it("returns subagent for subagent mode", () => {
    expect(assessPersonaForConsoleAssistant(basePersona({ mode: "subagent" }))).toBe("subagent")
  })

  it("returns disabled when persona is disabled", () => {
    expect(assessPersonaForConsoleAssistant(basePersona({ enabled: false }))).toBe("disabled")
  })

  it("returns inherit for inherit model strategy", () => {
    expect(assessPersonaForConsoleAssistant(basePersona({ modelStrategy: "inherit" }))).toBe("inherit")
  })

  it("returns user_choice for the user_choice model strategy", () => {
    expect(assessPersonaForConsoleAssistant(basePersona({ modelStrategy: "user_choice" }))).toBe("user_choice")
  })
})

describe("eligibilityLabel", () => {
  it("returns human-readable labels", () => {
    expect(eligibilityLabel("eligible")).toBe("Eligible")
    expect(eligibilityLabel("inherit")).toContain("Fixed")
  })
})
