import { describe, expect, it } from "bun:test"
import {
  POLICY_ACTION_HELP,
  POLICY_ACTION_LABELS,
  POLICY_ACTION_OPTIONS,
  displayedAction,
  isPolicyAction,
} from "./policy-actions"

describe("policy action choices", () => {
  it("offers Allow, Ask, Ask every time and Block", () => {
    expect(POLICY_ACTION_OPTIONS.map((option) => option.value)).toEqual(["allow", "ask", "ask_every_time", "deny"])
    expect(POLICY_ACTION_OPTIONS.map((option) => option.label)).toEqual(["Allow", "Ask", "Ask every time", "Block"])
    expect(POLICY_ACTION_LABELS.deny).toBe("Block")
  })

  it("explains that Ask may be allowed for the session for this exact call and Ask every time never is", () => {
    expect(POLICY_ACTION_HELP).toContain("these exact arguments")
    expect(POLICY_ACTION_HELP).toContain("Ask every time asks on every call")
  })

  it("shows a stored legacy ask_allow_session rule as Ask", () => {
    expect(displayedAction("ask_allow_session")).toBe("ask")
    expect(displayedAction("ask_every_time")).toBe("ask_every_time")
    expect(isPolicyAction("ask_allow_session")).toBe(true)
  })
})
