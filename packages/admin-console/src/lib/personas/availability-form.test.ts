import { describe, expect, it } from "bun:test"
import { AgentPersona } from "@vindcom/platform-core/schemas/agent-persona"
import { availabilityForm, availabilitySummary, availabilityValue, audienceSummary } from "./availability-form"

const ROLE = "c1000000-0000-4000-8000-000000000001"
const USER = "b1000000-0000-4000-8000-000000000011"

describe("availability form", () => {
  it("round-trips a stored availability in app order", () => {
    const stored = { apps: ["tui" as const, "desktop" as const], roleIds: [ROLE], userIds: [USER] }
    expect(availabilityValue(availabilityForm(stored))).toEqual({ apps: ["desktop", "tui"], roleIds: [ROLE], userIds: [USER] })
  })

  it("sends null when nothing is limited, so the persona reaches every app and everyone", () => {
    expect(availabilityValue(availabilityForm(undefined))).toBeNull()
  })

  it("keeps an explicit empty app list, which offers the persona in no app", () => {
    const value = availabilityValue({ ...availabilityForm(undefined), appsLimited: true })
    expect(value).toEqual({ apps: [] })
    expect(AgentPersona.Availability.safeParse(value).success).toBe(true)
  })

  it("summarises where and to whom a persona is offered", () => {
    expect(availabilitySummary(undefined)).toBe("Every app; Everyone")
    expect(availabilitySummary({ apps: [] })).toBe("No app; Everyone")
    expect(availabilitySummary({ apps: ["desktop", "vscode"], roleIds: [ROLE, ROLE], userIds: [USER] })).toBe(
      "Desktop, VS Code; 1 person, 2 roles",
    )
    expect(audienceSummary({ departmentIds: [ROLE] })).toBe("1 department")
  })
})
