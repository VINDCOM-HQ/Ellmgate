import { describe, expect, it } from "bun:test"
import { ImprovementTargeting } from "./improvement-targeting"

const ROLE = "0b8f3f9e-61a4-4d0c-9a39-6f3a1c2b7d01"

describe("ImprovementTargeting", () => {
  it("stores the delivered improvement policy with an optional audience", () => {
    const stored = ImprovementTargeting.Stored.parse({
      policy: { agents: ["build", "reviewer"], lessons: true },
      audience: { roleIds: [ROLE] },
    })
    expect(stored.policy.agents).toEqual(["build", "reviewer"])
    expect(ImprovementTargeting.Stored.parse({ policy: { agents: "all", lessons: false } }).audience).toBeUndefined()
  })

  it("refuses unknown members, apps in the audience and bad agent names", () => {
    expect(ImprovementTargeting.Stored.safeParse({ policy: { agents: "all", lessons: false }, extra: 1 }).success).toBe(false)
    expect(
      ImprovementTargeting.Stored.safeParse({ policy: { agents: "all", lessons: false }, audience: { apps: ["tui"] } })
        .success,
    ).toBe(false)
    expect(ImprovementTargeting.Stored.safeParse({ policy: { agents: ["Build"], lessons: false } }).success).toBe(false)
  })
})
