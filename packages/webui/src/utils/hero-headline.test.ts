import { describe, expect, it } from "bun:test"
import { firstNameFromEnterpriseUser, heroHeadlineForChat, salutationWordForLocalTime } from "./hero-headline"

describe("firstNameFromEnterpriseUser", () => {
  it("uses first token of displayName", () => {
    expect(
      firstNameFromEnterpriseUser({
        id: "1",
        email: "alex@example.com",
        displayName: "Alex Smith",
        enabled: true,
        roles: [],
      }),
    ).toBe("Alex")
  })

  it("falls back to email local part", () => {
    expect(
      firstNameFromEnterpriseUser({
        id: "1",
        email: "jane.doe@example.com",
        displayName: "",
        enabled: true,
        roles: [],
      }),
    ).toBe("jane")
  })

  it("returns undefined when user missing", () => {
    expect(firstNameFromEnterpriseUser(undefined)).toBeUndefined()
  })
})

describe("heroHeadlineForChat", () => {
  it("includes first name for known persona", () => {
    const s = heroHeadlineForChat({
      firstName: "Sam",
      agentName: "build",
      agents: [{ name: "build" }],
    })
    expect(s).toContain("Sam")
  })

  it("omits name when not provided", () => {
    const s = heroHeadlineForChat({
      firstName: undefined,
      agentName: "general",
      agents: [{ name: "general" }],
    })
    expect(s).not.toContain("{name}")
  })

  it("uses generic pool when no agent selected", () => {
    const s = heroHeadlineForChat({
      firstName: undefined,
      agentName: null,
      agents: [{ name: "build" }],
    })
    expect(s.length).toBeGreaterThan(5)
  })

  it("uses custom persona label when unknown key", () => {
    const s = heroHeadlineForChat({
      firstName: undefined,
      agentName: "Custom Bot",
      agents: [{ name: "Custom Bot" }],
    })
    expect(s).toContain("Custom Bot")
  })

  it("varietySalt can vary the line within one persona’s pool", () => {
    const seen = new Set<string>()
    for (let i = 0; i < 32; i++) {
      seen.add(
        heroHeadlineForChat({
          firstName: "Sam",
          agentName: "build",
          agents: [{ name: "build" }],
          varietySalt: i,
        }),
      )
    }
    expect(seen.size).toBeGreaterThan(1)
  })

  it("{salute} line follows local time (build persona, wire-up line)", () => {
    const agents = [{ name: "build" }]
    for (let v = 0; v < 64; v++) {
      const morning = new Date(2024, 2, 15, 9, 0, 0)
      const s = heroHeadlineForChat({
        firstName: "Sam",
        agentName: "build",
        agents,
        varietySalt: v,
        at: morning,
      })
      if (s.includes("wire up first")) {
        expect(s.startsWith("Morning Sam")).toBe(true)
        break
      }
      if (v === 63) throw new Error("expected salute line in pool")
    }
    for (let v = 0; v < 64; v++) {
      const afternoon = new Date(2024, 2, 15, 14, 0, 0)
      const s = heroHeadlineForChat({
        firstName: "Sam",
        agentName: "build",
        agents,
        varietySalt: v,
        at: afternoon,
      })
      if (s.includes("wire up first")) {
        expect(s.startsWith("Afternoon Sam")).toBe(true)
        break
      }
    }
  })
})

describe("salutationWordForLocalTime", () => {
  it("maps local hours to Morning, Afternoon, Evening, Night", () => {
    expect(salutationWordForLocalTime(new Date(2024, 0, 1, 5, 0, 0))).toBe("Morning")
    expect(salutationWordForLocalTime(new Date(2024, 0, 1, 11, 59, 0))).toBe("Morning")
    expect(salutationWordForLocalTime(new Date(2024, 0, 1, 12, 0, 0))).toBe("Afternoon")
    expect(salutationWordForLocalTime(new Date(2024, 0, 1, 16, 59, 0))).toBe("Afternoon")
    expect(salutationWordForLocalTime(new Date(2024, 0, 1, 17, 0, 0))).toBe("Evening")
    expect(salutationWordForLocalTime(new Date(2024, 0, 1, 21, 59, 0))).toBe("Evening")
    expect(salutationWordForLocalTime(new Date(2024, 0, 1, 22, 0, 0))).toBe("Night")
    expect(salutationWordForLocalTime(new Date(2024, 0, 1, 4, 59, 0))).toBe("Night")
  })
})
