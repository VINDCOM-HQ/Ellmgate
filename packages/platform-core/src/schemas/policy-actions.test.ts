import { describe, expect, it } from "bun:test"
import { Policy } from "./policy"

describe("policy actions", () => {
  it("are allow, ask, ask every time, deny and the legacy ask_allow_session", () => {
    expect([...Policy.ACTIONS]).toEqual(["allow", "ask", "ask_every_time", "deny", "ask_allow_session"])
    expect([...Policy.EDITABLE_ACTIONS]).toEqual(["allow", "ask", "ask_every_time", "deny"])
    expect(Policy.Action.safeParse("askAllowAlways").success).toBe(false)
    expect(Policy.Action.safeParse("always").success).toBe(false)
  })

  it("offers an approval for the session for ask and the legacy ask_allow_session only", () => {
    expect(Policy.remembersForSession("ask")).toBe(true)
    expect(Policy.remembersForSession("ask_allow_session")).toBe(true)
    expect(Policy.remembersForSession("ask_every_time")).toBe(false)
    expect(Policy.remembersForSession("allow")).toBe(false)
    expect(Policy.remembersForSession("deny")).toBe(false)
  })

  it("prompts for every ask action", () => {
    expect(Policy.prompts("ask")).toBe(true)
    expect(Policy.prompts("ask_every_time")).toBe(true)
    expect(Policy.prompts("ask_allow_session")).toBe(true)
    expect(Policy.prompts("allow")).toBe(false)
    expect(Policy.prompts("deny")).toBe(false)
  })

  it("reads the legacy ask_allow_session as ask", () => {
    expect(Policy.normalised("ask_allow_session")).toBe("ask")
    expect(Policy.normalised("ask_every_time")).toBe("ask_every_time")
  })

  it("orders deny over ask every time over ask over allow", () => {
    expect(Policy.strictest("allow", "ask")).toBe("ask")
    expect(Policy.strictest("ask", "ask_every_time")).toBe("ask_every_time")
    expect(Policy.strictest("ask_every_time", "deny")).toBe("deny")
    expect(Policy.strictest("deny", "allow")).toBe("deny")
    expect(Policy.strictest("ask_allow_session", "ask_every_time")).toBe("ask_every_time")
  })

  it("accepts every action on a stored rule", () => {
    for (const action of Policy.ACTIONS) {
      expect(Policy.Rule.safeParse({ permission: "edit", action }).success).toBe(true)
    }
  })
})
