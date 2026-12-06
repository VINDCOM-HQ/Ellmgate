import { describe, it, expect } from "bun:test"
import {
  TOOL_ACCESS_CATEGORIES,
  defaultForm,
  formatPolicyTargets,
  formatRuleSummary,
  nestedPermissionToRules,
  policyTargetSummary,
  policyTypes,
  rulesToNestedPermission,
  type PolicyRule,
} from "./permission-rules"

describe("nestedPermissionToRules", () => {
  it("returns [] for null/undefined/empty", () => {
    expect(nestedPermissionToRules(null)).toEqual([])
    expect(nestedPermissionToRules(undefined)).toEqual([])
    expect(nestedPermissionToRules({})).toEqual([])
  })

  it("maps a flat string value to a wildcard-pattern rule", () => {
    expect(nestedPermissionToRules({ bash: "deny" })).toEqual([{ permission: "bash", pattern: "*", action: "deny" }])
  })

  it("maps a nested pattern map to one rule per pattern", () => {
    const rules = nestedPermissionToRules({ edit: { "*.env": "deny", "*": "ask" } })
    expect(rules).toEqual([
      { permission: "edit", pattern: "*.env", action: "deny" },
      { permission: "edit", pattern: "*", action: "ask" },
    ])
  })

  it("handles multiple permission keys together", () => {
    const rules = nestedPermissionToRules({ bash: "allow", read: { "*.env": "ask" } })
    expect(rules).toEqual([
      { permission: "bash", pattern: "*", action: "allow" },
      { permission: "read", pattern: "*.env", action: "ask" },
    ])
  })
})

describe("rulesToNestedPermission", () => {
  it("returns {} for an empty rule list", () => {
    expect(rulesToNestedPermission([])).toEqual({})
  })

  it("collapses a wildcard-pattern rule to a flat string", () => {
    expect(rulesToNestedPermission([{ permission: "bash", pattern: "*", action: "deny" }])).toEqual({ bash: "deny" })
  })

  it("keeps a non-wildcard-pattern rule as a nested map", () => {
    expect(rulesToNestedPermission([{ permission: "edit", pattern: "*.env", action: "deny" }])).toEqual({
      edit: { "*.env": "deny" },
    })
  })

  it("upgrades a flat value to a nested map when a later rule adds a specific pattern", () => {
    const rules: PolicyRule[] = [
      { permission: "read", pattern: "*", action: "allow" },
      { permission: "read", pattern: "*.env", action: "ask" },
    ]
    expect(rulesToNestedPermission(rules)).toEqual({ read: { "*": "allow", "*.env": "ask" } })
  })

  it("skips intent-shaped rules -- personas don't use shell-intent matching", () => {
    const rules: PolicyRule[] = [
      { permission: "bash", pattern: "*", action: "deny", intent: "delete", pathPattern: "**" },
    ]
    expect(rulesToNestedPermission(rules)).toEqual({})
  })

  it("skips rules missing a required field", () => {
    expect(rulesToNestedPermission([{ permission: "", pattern: "*", action: "deny" }])).toEqual({})
  })
})

describe("round-trip fidelity", () => {
  it("nested -> rules -> nested reproduces the original value", () => {
    const original = { bash: "allow", edit: { "*.env": "deny", "*.md": "allow" }, read: "ask" }
    expect(rulesToNestedPermission(nestedPermissionToRules(original))).toEqual(original)
  })

  it("round-trips a permission key the editor has no tool row for", () => {
    const stored = { "*": "deny", read: "allow", hive_mind_search: "allow", custom_tool: { "src/**": "ask" } }
    expect(rulesToNestedPermission(nestedPermissionToRules(stored))).toEqual(stored)
  })

  it("offers no Enterprise-only tool row in Community", () => {
    expect(TOOL_ACCESS_CATEGORIES.map((category) => category.id)).not.toContain("hive_mind_search")
  })

  it("rules -> nested -> rules reproduces an equivalent rule set (order-independent)", () => {
    const original: PolicyRule[] = [
      { permission: "bash", pattern: "*", action: "deny" },
      { permission: "edit", pattern: "*.env", action: "deny" },
      { permission: "edit", pattern: "*", action: "ask" },
    ]
    const roundTripped = nestedPermissionToRules(rulesToNestedPermission(original))
    expect(new Set(roundTripped.map((r) => JSON.stringify(r)))).toEqual(new Set(original.map((r) => JSON.stringify(r))))
  })
})

describe("content-filter policies in the Policy Builder", () => {
  it("offers content-filter as a policy type", () => {
    expect(policyTypes.map((t) => t.value)).toContain("content_filter")
  })

  it("starts a new form with no content-filter rules", () => {
    expect(defaultForm().filterRules).toEqual([])
  })

  it("summarises stored content-filter rules, which carry no action, as blocking patterns", () => {
    const stored = [{ pattern: "secret", reason: "Credentials" }] as unknown as PolicyRule[]
    expect(formatRuleSummary(stored, "content_filter")).toBe("1 blocking pattern")
  })

  it("keeps the action summary for permission policies", () => {
    expect(formatRuleSummary([{ permission: "bash", pattern: "*", action: "deny" }], "tool")).toBe("1 rule (1 deny)")
  })
})

describe("attachment policies in the Policy Builder", () => {
  it("offers attachment as a policy type", () => {
    expect(policyTypes.map((t) => t.value)).toContain("attachment")
  })

  it("starts a new form with the gateway's attachment defaults", () => {
    expect(defaultForm().attachment).toEqual({
      allowAttachments: true,
      maxFileMb: "10",
      maxTotalMb: "30",
      maxFileCount: "10",
      allowedMimeTypes: [],
      otherMimeTypes: "",
    })
  })

  it("summarises a stored attachment rule", () => {
    const stored = [
      { allowAttachments: false, maxFileBytes: 1024, maxTotalBytes: 1024, maxFileCount: 1, allowedMimeTypes: [] },
    ] as unknown as PolicyRule[]
    expect(formatRuleSummary(stored, "attachment")).toBe("Attachments blocked")
  })
})

describe("policy targets in the Policy Builder", () => {
  const roles = [{ id: "r1", name: "Engineering" }]

  it("starts a new form with no role or user targets", () => {
    expect(defaultForm().selectedRoleIds).toEqual([])
    expect(defaultForm().selectedUserIds).toEqual([])
  })

  it("explains who a policy applies to", () => {
    expect(policyTargetSummary(0, 0)).toBe("No roles or users selected - policy applies to ALL users.")
    expect(policyTargetSummary(2, 0)).toBe("Policy applies to 2 selected roles only.")
    expect(policyTargetSummary(0, 1)).toBe("Policy applies to 1 specific user only.")
    expect(policyTargetSummary(1, 3)).toBe("Policy applies to 1 selected role and 3 specific users only.")
  })

  it("lists role names and a user count in the table", () => {
    expect(formatPolicyTargets([], [], roles)).toBe("All users")
    expect(formatPolicyTargets(["r1"], [], roles)).toBe("Engineering")
    expect(formatPolicyTargets(["r1"], ["u1", "u2"], roles)).toBe("Engineering, 2 users")
    expect(formatPolicyTargets([], ["u1"], roles)).toBe("1 user")
    expect(formatPolicyTargets(["abcdef1234"], [], roles)).toBe("abcdef12")
  })
})
