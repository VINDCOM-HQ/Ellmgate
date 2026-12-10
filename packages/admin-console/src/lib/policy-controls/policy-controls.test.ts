import { describe, expect, it } from "bun:test"
import { PolicyCapabilities } from "@vindcom/platform-core/schemas/policy-capabilities"
import { PolicyBlock } from "@vindcom/platform-core/schemas/policy-block"
import { legacyControlRules } from "./legacy-expansion"
import { policyOnBlock, resolveCallerControls, storedControls, withControlRules } from "./resolve"
import { effectiveResult, ruleOverride, type EffectivePolicy } from "./effective"
import {
  addableControls,
  controlChips,
  paramProblem,
  redundancyNotices,
  withControl,
  withParam,
  withoutControl,
} from "./controls-view"

const ROLE = "r0000000-0000-4000-8000-000000000001"
const OTHER_ROLE = "r0000000-0000-4000-8000-000000000002"
const USER = "u0000000-0000-4000-8000-000000000001"
const CALLER = { roleIds: [ROLE], userId: USER }

const control = (id: string, params: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  ...PolicyCapabilities.newControl(id),
  params,
  ...extra,
})

const policy = (overrides: Partial<EffectivePolicy> & { controls?: unknown[] }): EffectivePolicy => ({
  name: "Policy",
  enabled: true,
  roleIds: [],
  userIds: [],
  priority: 0,
  rules: [],
  controls: [],
  onBlock: "inherit",
  ...overrides,
})

const OVERRIDES = { ...PolicyBlock.DEFAULTS, allowPolicyOverride: true }

describe("legacy expansion for engines that predate controls", () => {
  it("expands every control in the contract into capability rules or a tool rule", () => {
    for (const entry of PolicyCapabilities.CONTROLS) {
      const params = entry.params.includes("groups") ? { groups: ["env"] } : {}
      expect(legacyControlRules({ id: entry.id, params }).length).toBeGreaterThan(0)
    }
  })

  it("keeps today's preset expansion for Read-Only and approvals", () => {
    const readOnly = PolicyCapabilities.PRESETS.find((preset) => preset.id === "read_only")
    expect(legacyControlRules({ id: "read_only" })).toEqual(
      PolicyCapabilities.capabilityRules(readOnly?.capabilities ?? [], "deny"),
    )
    expect(legacyControlRules({ id: "approve_edits" }).map((rule) => rule.action)).toEqual(["ask", "ask"])
  })

  it("covers at least the old Maximum Restriction preset", () => {
    const sandbox = PolicyCapabilities.PRESETS.find((preset) => preset.id === "sandbox")
    const permissions = legacyControlRules({ id: "maximum_restriction" }).map((rule) => rule.permission)
    for (const id of sandbox?.capabilities ?? []) expect(permissions).toContain(`capability:${id}`)
  })

  it("protects only known sensitive file groups and turns the shell off by its tool name", () => {
    expect(legacyControlRules({ id: "protect_sensitive_files", params: { groups: ["env", "bogus"] } })).toEqual(
      PolicyCapabilities.sensitiveFileRules("env", "deny"),
    )
    expect(legacyControlRules({ id: "no_shell" })).toEqual([{ permission: "bash", pattern: "*", action: "deny" }])
    expect(legacyControlRules({ id: "unknown_control" })).toEqual([])
  })
})

describe("resolving controls for a caller", () => {
  it("applies only enabled policies that target the caller", () => {
    const resolved = resolveCallerControls(
      [
        policy({ controls: [control("no_shell")] }),
        policy({ roleIds: [OTHER_ROLE], controls: [control("no_delete")] }),
        policy({ roleIds: [ROLE], controls: [control("block_network")] }),
        policy({ enabled: false, controls: [control("no_containers")] }),
        policy({ userIds: [USER], controls: [control("no_system_admin")] }),
      ],
      CALLER,
      PolicyBlock.DEFAULTS,
    )
    expect(resolved.map((entry) => entry.id).sort()).toEqual(["block_network", "no_shell", "no_system_admin"])
  })

  it("lets the strictest win regardless of priority: groups union, trusted programs intersect", () => {
    const trusted = { name: "rm", pathGlob: "/usr/bin/rm" }
    const other = { name: "shred", pathGlob: "/usr/bin/shred" }
    const resolved = resolveCallerControls(
      [
        policy({
          priority: 10,
          controls: [control("protect_sensitive_files", { groups: ["env"] }), control("no_delete", { trustedPrograms: [trusted, other] })],
        }),
        policy({
          priority: 0,
          controls: [control("protect_sensitive_files", { groups: ["key"] }), control("no_delete", { trustedPrograms: [trusted] })],
        }),
      ],
      CALLER,
      PolicyBlock.DEFAULTS,
    )
    expect(resolved.find((entry) => entry.id === "protect_sensitive_files")?.params).toEqual({ groups: ["env", "key"] })
    expect(resolved.find((entry) => entry.id === "no_delete")?.params).toEqual({ trustedPrograms: [trusted] })
  })

  it("drops trust when one applicable policy trusts nothing", () => {
    const resolved = resolveCallerControls(
      [
        policy({ controls: [control("no_delete", { trustedPrograms: [{ name: "rm", pathGlob: "/bin/rm" }] })] }),
        policy({ controls: [control("no_delete")] }),
      ],
      CALLER,
      PolicyBlock.DEFAULTS,
    )
    expect(resolved).toEqual([{ id: "no_delete", version: 1, params: {} }])
  })

  it("sends a policy's block choice only when the deployment allows overrides, and end_turn wins", () => {
    const policies = [
      policy({ onBlock: "continue", controls: [control("no_delete")] }),
      policy({ onBlock: "end_turn", controls: [control("no_delete")] }),
      policy({ onBlock: "continue", controls: [control("no_shell")] }),
    ]
    expect(resolveCallerControls(policies, CALLER, PolicyBlock.DEFAULTS).some((entry) => "onBlock" in entry)).toBe(false)
    const allowed = resolveCallerControls(policies, CALLER, OVERRIDES)
    expect(allowed.find((entry) => entry.id === "no_delete")?.onBlock).toBe("end_turn")
    expect(allowed.find((entry) => entry.id === "no_shell")?.onBlock).toBe("continue")
  })

  it("a policy left on the default keeps the merged control on the default", () => {
    const resolved = resolveCallerControls(
      [policy({ onBlock: "continue", controls: [control("no_delete")] }), policy({ controls: [control("no_delete")] })],
      CALLER,
      OVERRIDES,
    )
    expect(resolved[0]).toEqual({ id: "no_delete", version: 1, params: {} })
  })

  it("ignores stored controls the contract does not know", () => {
    expect(storedControls([{ id: "gone", version: 1, params: {} }, control("no_shell"), "junk"])).toEqual([
      control("no_shell"),
    ])
    expect(policyOnBlock("stop")).toBe("inherit")
  })

  it("adds the legacy expansion after custom rules and tags rules with the policy's block choice", () => {
    const expanded = withControlRules(
      policy({ onBlock: "continue", rules: [{ permission: "read", pattern: "*", action: "allow" }], controls: [control("no_delete")] }),
      OVERRIDES,
    )
    expect(expanded.rules).toEqual([
      { permission: "read", pattern: "*", action: "allow", onBlock: "continue" },
      { permission: "capability:file_delete", pattern: "*", action: "deny", onBlock: "continue" },
    ])
    const untagged = withControlRules(policy({ onBlock: "continue", controls: [control("no_delete")] }), PolicyBlock.DEFAULTS)
    expect(untagged.rules).toEqual([{ permission: "capability:file_delete", pattern: "*", action: "deny" }])
  })
})

describe("effective result", () => {
  const row = (rows: ReturnType<typeof effectiveResult>, id: string) => rows.find((entry) => entry.id === id)

  it("shows the control that decides, even over a higher-priority custom allow", () => {
    const rows = effectiveResult(
      [
        policy({ name: "Guard", priority: 0, controls: [control("no_delete")] }),
        policy({
          name: "Loose",
          priority: 100,
          rules: [{ permission: "capability:file_delete", pattern: "*", action: "allow" }],
        }),
      ],
      CALLER,
    )
    expect(row(rows, "file_delete")).toMatchObject({
      verdict: "deny",
      layer: { kind: "control", control: "No file deletion", policy: "Guard" },
    })
    expect(row(rows, "unknown")?.verdict).toBe("deny")
    expect(row(rows, "script_committed")?.verdict).toBe("allow")
    expect(row(rows, "project_runner")?.verdict).toBe("conditional")
  })

  it("lets a custom rule tighten what controls allow, and falls back to the default", () => {
    const rows = effectiveResult(
      [policy({ name: "Ask network", rules: [{ permission: "capability:network_outbound", action: "ask" }] })],
      CALLER,
    )
    expect(row(rows, "network_outbound")).toMatchObject({ verdict: "ask", layer: { kind: "rule", policy: "Ask network" } })
    expect(row(rows, "file_delete")).toMatchObject({ verdict: "allow", layer: { kind: "default" } })
  })

  it("Read-Only denies every capability, program class and the file edit tools", () => {
    const rows = effectiveResult([policy({ controls: [control("read_only")] })], CALLER)
    for (const entry of rows.filter((candidate) => candidate.section !== "tools")) expect(entry.verdict).toBe("deny")
    expect(row(rows, "file_tools")?.verdict).toBe("deny")
    expect(row(rows, "shell")?.verdict).toBe("allow")
  })

  it("No command line denies the shell and every program class; approvals ask", () => {
    const rows = effectiveResult([policy({ controls: [control("no_shell"), control("approve_edits")] })], CALLER)
    expect(row(rows, "shell")?.verdict).toBe("deny")
    expect(row(rows, "interpreter")?.verdict).toBe("deny")
    expect(row(rows, "file_write")?.verdict).toBe("ask")
    expect(row(rows, "file_tools")?.verdict).toBe("ask")
  })

  it("ignores policies that do not apply to the chosen role or user", () => {
    const rows = effectiveResult([policy({ roleIds: [OTHER_ROLE], controls: [control("read_only")] })], CALLER)
    expect(rows.every((entry) => entry.verdict === "allow")).toBe(true)
  })
})

describe("custom rules a control overrides", () => {
  const guarded = { controls: [control("no_delete"), control("protect_sensitive_files", { groups: ["env"] }), control("no_shell")] }

  it("names the control that wins over a looser custom rule", () => {
    expect(ruleOverride({ permission: "capability:file_delete", pattern: "*", action: "allow" }, guarded)).toBe(
      "No file deletion",
    )
    expect(ruleOverride({ permission: "*", intent: "delete", action: "ask" }, guarded)).toBe("No file deletion")
    expect(ruleOverride({ permission: "*", intent: "write", pathPattern: "*.env", action: "allow" }, guarded)).toBe(
      "Protect sensitive files",
    )
    expect(ruleOverride({ permission: "bash", pattern: "git *", action: "allow" }, guarded)).toBe("No command line")
  })

  it("says nothing when the rule is as strict or unrelated", () => {
    expect(ruleOverride({ permission: "capability:file_delete", pattern: "*", action: "deny" }, guarded)).toBeNull()
    expect(ruleOverride({ permission: "read", pattern: "*", action: "allow" }, guarded)).toBeNull()
    expect(ruleOverride({ permission: "*", intent: "write", pathPattern: "*.txt", action: "allow" }, guarded)).toBeNull()
  })
})

describe("controls panel view", () => {
  it("offers controls grouped as the contract groups them, without ones already chosen", () => {
    const groups = addableControls([control("no_shell")])
    expect(groups.map((group) => group.label)).toEqual(["Execution", "Files", "Network", "System"])
    expect(groups.flatMap((group) => group.options.map((option) => option.id))).not.toContain("no_shell")
    expect(groups.flatMap((group) => group.options)).toHaveLength(PolicyCapabilities.CONTROLS.length - 1)
  })

  it("adds a control once, with the contract's version and defaults, and removes it", () => {
    const added = withControl(withControl([], "read_only"), "read_only")
    expect(added).toEqual([{ id: "read_only", version: 2, params: {} }])
    expect(withControl(added, "not_a_control")).toEqual(added)
    expect(withoutControl(added, "read_only")).toEqual([])
  })

  it("sets and clears a parameter and flags an empty file group choice", () => {
    const chosen = withControl([], "protect_sensitive_files")
    const cleared = withParam(chosen, "protect_sensitive_files", "groups", [])
    expect(cleared[0]?.params).toEqual({})
    expect(paramProblem(cleared[0] ?? control("no_shell"))).toBe("Choose at least one file group.")
    expect(paramProblem(withParam(chosen, "protect_sensitive_files", "groups", ["env"])[0] ?? control("no_shell"))).toBeNull()
  })

  it("warns about controls another chosen control already covers", () => {
    const notices = redundancyNotices([control("maximum_restriction"), control("no_delete")])
    expect(notices).toEqual(["No file deletion is already covered by Maximum restriction. You can remove it."])
  })

  it("lists control chips with their versions for the policy table", () => {
    expect(controlChips([control("read_only"), { id: "gone", version: 1 }])).toEqual([
      { id: "read_only", label: "Read-Only", version: 2 },
    ])
  })
})
