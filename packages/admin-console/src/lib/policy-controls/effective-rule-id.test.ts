import { describe, expect, it } from "bun:test"
import { effectiveResult, type EffectivePolicy } from "./effective"

const CALLER = { roleIds: [], userId: null }

const policy = (name: string, priority: number, rules: unknown[]): EffectivePolicy => ({
  name,
  enabled: true,
  roleIds: [],
  userIds: [],
  priority,
  rules,
  controls: [],
  onBlock: "inherit",
})

const decidedBy = (policies: readonly EffectivePolicy[], id: string) =>
  effectiveResult(policies, CALLER).find((row) => row.id === id)?.layer

describe("the effective result's deciding rule", () => {
  it("names the id of the custom rule that decides", () => {
    const policies = [
      policy("Ask", 0, [{ ruleId: "019b0a52-7c00-7a3e-9d41-5b2f8c6e6a01", permission: "capability:network_outbound", pattern: "*", action: "ask" }]),
      policy("Deny", 10, [{ ruleId: "019b0a52-7c00-7a3e-9d41-5b2f8c6e6a02", permission: "capability:network_outbound", pattern: "*", action: "deny" }]),
    ]
    expect(decidedBy(policies, "network_outbound")).toEqual({
      kind: "rule",
      policy: "Deny",
      ruleId: "019b0a52-7c00-7a3e-9d41-5b2f8c6e6a02",
    })
  })

  it("leaves the id out for a rule not saved yet and for a malformed id", () => {
    expect(decidedBy([policy("Draft", 0, [{ permission: "capability:file_delete", pattern: "*", action: "deny" }])], "file_delete")).toEqual({
      kind: "rule",
      policy: "Draft",
    })
    expect(
      decidedBy([policy("Odd", 0, [{ ruleId: "not an id", permission: "capability:file_delete", pattern: "*", action: "deny" }])], "file_delete"),
    ).toEqual({ kind: "rule", policy: "Odd" })
  })
})
