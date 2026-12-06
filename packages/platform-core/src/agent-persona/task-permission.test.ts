import { describe, expect, it } from "bun:test"
import { isTaskDelegationAllowed } from "./task-permission"

describe("isTaskDelegationAllowed", () => {
  it("allows all subagents when permission is empty", () => {
    expect(isTaskDelegationAllowed({}, "security-review")).toBe(true)
    expect(isTaskDelegationAllowed(null, "explore")).toBe(true)
  })

  it("allows via top-level wildcard allow", () => {
    expect(isTaskDelegationAllowed({ "*": "allow" }, "code-review")).toBe(true)
  })

  it("denies via task-specific deny rules", () => {
    expect(isTaskDelegationAllowed({ task: { "*": "allow", explore: "deny" } }, "explore")).toBe(false)
    expect(isTaskDelegationAllowed({ task: { "*": "allow", explore: "deny" } }, "code-review")).toBe(true)
  })

  it("denies when top-level wildcard is deny", () => {
    expect(isTaskDelegationAllowed({ "*": "deny" }, "general")).toBe(false)
  })
})
