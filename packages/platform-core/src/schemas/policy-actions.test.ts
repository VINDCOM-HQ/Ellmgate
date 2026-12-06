import { describe, expect, it } from "bun:test"
import { Policy } from "./policy"

describe("policy actions", () => {
  it("are allow, ask with the session remembered, ask every time and deny", () => {
    expect([...Policy.ACTIONS]).toEqual(["allow", "ask_allow_session", "ask", "deny"])
    expect(Policy.Action.safeParse("askAllowAlways").success).toBe(false)
    expect(Policy.Action.safeParse("always").success).toBe(false)
  })

  it("remembers an approval for the session only for ask_allow_session", () => {
    expect(Policy.remembersForSession("ask_allow_session")).toBe(true)
    expect(Policy.remembersForSession("ask")).toBe(false)
    expect(Policy.remembersForSession("allow")).toBe(false)
    expect(Policy.remembersForSession("deny")).toBe(false)
  })

  it("prompts for both ask actions", () => {
    expect(Policy.prompts("ask")).toBe(true)
    expect(Policy.prompts("ask_allow_session")).toBe(true)
    expect(Policy.prompts("allow")).toBe(false)
    expect(Policy.prompts("deny")).toBe(false)
  })

  it("orders deny over ask every time over ask for the session over allow", () => {
    expect(Policy.strictest("allow", "ask_allow_session")).toBe("ask_allow_session")
    expect(Policy.strictest("ask_allow_session", "ask")).toBe("ask")
    expect(Policy.strictest("ask", "deny")).toBe("deny")
    expect(Policy.strictest("deny", "allow")).toBe("deny")
  })

  it("accepts every action on a stored rule", () => {
    for (const action of Policy.ACTIONS) {
      expect(Policy.Rule.safeParse({ permission: "edit", action }).success).toBe(true)
    }
  })
})
