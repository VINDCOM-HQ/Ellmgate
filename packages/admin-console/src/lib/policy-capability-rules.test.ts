import { describe, expect, it } from "bun:test"
import { PolicyCapabilities } from "@vindcom/platform-core/schemas/policy-capabilities"
import { CAPABILITY_OPTIONS, capabilityRules, mergeRules } from "./policy-capability-rules"
import type { PolicyRule } from "./permission-rules"

describe("capability checkboxes", () => {
  it("offer file changes alongside the other capabilities", () => {
    expect(CAPABILITY_OPTIONS.map((option) => option.id)).toContain("file_write")
    expect(CAPABILITY_OPTIONS.map((option) => option.id)).toContain("file_delete")
  })

  it("store one shell-agnostic capability rule per checkbox", () => {
    expect(capabilityRules(["file_delete", "network_outbound"], "deny")).toEqual([
      { permission: "capability:file_delete", pattern: "*", action: "deny" },
      { permission: "capability:network_outbound", pattern: "*", action: "deny" },
    ])
  })

  it("never pre-fill a shell pattern", () => {
    for (const option of CAPABILITY_OPTIONS) {
      const [rule] = capabilityRules([option.id], "deny")
      expect(rule.pattern).toBe("*")
      expect(rule.permission.startsWith("bash")).toBe(false)
    }
  })
})

describe("mergeRules", () => {
  const existing: PolicyRule[] = [
    { permission: "bash", pattern: "rm -rf *", action: "deny" },
    { permission: "capability:file_delete", pattern: "*", action: "ask" },
  ]

  it("adds only rules the policy does not already hold", () => {
    const merged = mergeRules(existing, [
      { permission: "capability:file_delete", pattern: "*", action: "deny" },
      { permission: "capability:file_write", pattern: "*", action: "deny" },
    ])
    expect(merged.added).toBe(1)
    expect(merged.rules).toEqual([...existing, { permission: "capability:file_write", pattern: "*", action: "deny" }])
  })

  it("treats a legacy bash category rule as the same capability", () => {
    const merged = mergeRules(
      [{ permission: "bash:file_delete", pattern: "*", action: "deny" }],
      capabilityRules(["file_delete"], "deny"),
    )
    expect(merged.added).toBe(0)
  })

  it("keeps intent rules for different paths apart", () => {
    const env = PolicyCapabilities.sensitiveFileRules("env", "deny")
    const merged = mergeRules(env, [...env, ...PolicyCapabilities.sensitiveFileRules("pem", "deny")])
    expect(merged.added).toBe(2)
  })

  it("leaves a hand-written shell rule exactly as written", () => {
    const merged = mergeRules(existing, capabilityRules(["file_write"], "deny"))
    expect(merged.rules[0]).toEqual({ permission: "bash", pattern: "rm -rf *", action: "deny" })
  })
})
