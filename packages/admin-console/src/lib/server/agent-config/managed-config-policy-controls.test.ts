import { describe, expect, it } from "bun:test"
import { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"
import { PolicyBlock } from "@vindcom/platform-core/schemas/policy-block"
import { PolicyCapabilities } from "@vindcom/platform-core/schemas/policy-capabilities"
import { callerToolRules } from "#lib/server/policy-scope.ts"
import { resolveCallerControls, withControlRules } from "#lib/policy-controls/resolve.ts"
import { policyRules } from "./managed-config-mapping"

const ROLE = "r0000000-0000-4000-8000-000000000001"
const caller = { roleIds: [ROLE], userId: null }

const row = (overrides: Record<string, unknown>) => ({
  enabled: true,
  roleIds: [] as string[],
  userIds: [] as string[],
  priority: 0,
  rules: [] as unknown[],
  controls: [] as unknown[],
  onBlock: "inherit",
  ...overrides,
})

function delivered(policies: readonly ReturnType<typeof row>[], settings: PolicyBlock.Settings) {
  return policyRules(
    callerToolRules(
      [],
      policies.map((policy) => withControlRules(policy, settings)),
      caller,
    ),
  )
}

describe("managed rules for engines that predate controls", () => {
  it("still carry today's capability-rule expansion of every applicable control", () => {
    const rules = delivered(
      [row({ controls: [PolicyCapabilities.newControl("block_network")] }), row({ roleIds: ["other"], controls: [PolicyCapabilities.newControl("no_shell")] })],
      PolicyBlock.DEFAULTS,
    )
    const wire = (JSON.parse(JSON.stringify(rules)) as { permission: string }[]).sort((a, b) =>
      a.permission.localeCompare(b.permission),
    )
    expect(wire).toEqual([
      { ruleId: expect.any(String), permission: "capability:network_listen", pattern: "*", action: "deny" },
      { ruleId: expect.any(String), permission: "capability:network_outbound", pattern: "*", action: "deny" },
    ])
  })

  it("carry a policy's block choice on its rules only while overrides are allowed", () => {
    const policies = [
      row({
        onBlock: "continue",
        rules: [{ permission: "webfetch", pattern: "*", action: "ask" }],
        controls: [{ ...PolicyCapabilities.newControl("no_delete"), onBlock: "end_turn" }],
      }),
    ]
    expect(delivered(policies, PolicyBlock.DEFAULTS).some((rule) => rule.onBlock !== undefined)).toBe(false)
    const allowed = delivered(policies, { ...PolicyBlock.DEFAULTS, allowPolicyOverride: true })
    expect(allowed).toEqual([
      { ruleId: expect.any(String), permission: "webfetch", pattern: "*", action: "ask", onBlock: "continue" },
      { ruleId: expect.any(String), permission: "capability:file_delete", pattern: "*", action: "deny", onBlock: "end_turn" },
    ])
    for (const rule of allowed) expect(ManagedConfigV2.PolicyRule.parse(rule)).toEqual(rule)
  })
})

describe("engine-facing policy order", () => {
  it("delivers custom rules in ascending priority so the highest priority, listed first in the console, matches last and wins", () => {
    const allow = row({ priority: 10, rules: [{ permission: "webfetch", pattern: "*", action: "allow" }] })
    const deny = row({ priority: 20, rules: [{ permission: "webfetch", pattern: "*", action: "deny" }] })
    const actions = (policies: ReturnType<typeof row>[]) =>
      delivered(policies, PolicyBlock.DEFAULTS).map((rule) => rule.action)
    expect(actions([deny, allow])).toEqual(["allow", "deny"])
    expect(actions([{ ...deny, priority: 10 }, { ...allow, priority: 20 }])).toEqual(["deny", "allow"])
  })
})

describe("managed config controls", () => {
  it("are resolved per caller in the shape the signed config accepts", () => {
    const controls = resolveCallerControls(
      [
        row({ onBlock: "continue", controls: [{ ...PolicyCapabilities.newControl("protect_sensitive_files"), params: { groups: ["env"] } }] }),
        row({ controls: [PolicyCapabilities.newControl("read_only")] }),
        row({ roleIds: ["other"], controls: [PolicyCapabilities.newControl("no_shell")] }),
      ],
      caller,
      { ...PolicyBlock.DEFAULTS, allowPolicyOverride: true },
    )
    expect(ManagedConfigV2.Body.shape.controls.parse(controls)).toEqual([
      { id: "read_only", version: 2, params: {} },
      { id: "protect_sensitive_files", version: 1, params: { groups: ["env"] }, onBlock: "continue" },
    ])
  })
})

describe("managed config policy block contract", () => {
  it("accepts the deployment block settings and refuses values outside the contract", () => {
    const schema = ManagedConfigV2.Body.shape.policyBlock
    expect(schema.parse(PolicyBlock.DEFAULTS)).toEqual(PolicyBlock.DEFAULTS)
    expect(schema.safeParse({ ...PolicyBlock.DEFAULTS, perTurnLimit: 11 }).success).toBe(false)
    expect(schema.safeParse({ ...PolicyBlock.DEFAULTS, default: "inherit" }).success).toBe(false)
    expect(ManagedConfigV2.PolicyRule.safeParse({ permission: "x", pattern: "*", action: "deny", onBlock: "inherit" }).success).toBe(
      false,
    )
  })

  it("defaults every deployment to ending the turn", () => {
    expect(PolicyBlock.DEFAULTS).toEqual({ default: "end_turn", allowPolicyOverride: false, perTurnLimit: 2, perSessionLimit: 5 })
  })
})
