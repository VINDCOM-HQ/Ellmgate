import { describe, expect, it } from "bun:test"
import { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"
import { PolicyBlock } from "@vindcom/platform-core/schemas/policy-block"
import { PolicyCapabilities } from "@vindcom/platform-core/schemas/policy-capabilities"
import { callerToolRules, type ScopedToolPermissionRow } from "#lib/server/policy-scope.ts"
import { withControlRules } from "#lib/policy-controls/resolve.ts"
import { legacyControlRules } from "#lib/policy-controls/legacy-expansion.ts"
import { controlRuleId } from "#lib/server/policy-rule-ids.ts"
import { orderedGatewayRules } from "#lib/server/gateway-agent-tools/caller-policy.ts"
import { policyRulesForTool } from "#lib/server/gateway-agent-tools/permissions.ts"
import { toolPermissionRules } from "./managed-config-mapping"

const ROLE = "r0000000-0000-4000-8000-000000000001"
const caller = { roleIds: [ROLE], userId: null }
const FIRST = "e3000000-0000-4000-8000-000000000031"
const SECOND = "e3000000-0000-4000-8000-000000000032"

const row = (id: string, overrides: Record<string, unknown>) => ({
  id,
  name: id,
  enabled: true,
  roleIds: [] as string[],
  userIds: [] as string[],
  priority: 0,
  rules: [] as unknown[],
  controls: [] as unknown[],
  onBlock: "inherit",
  ...overrides,
})

type Row = ReturnType<typeof row>

function delivered(policies: readonly Row[], toolPermissions: readonly ScopedToolPermissionRow[] = []) {
  return toolPermissionRules(
    callerToolRules(
      toolPermissions,
      policies.map((policy) =>
        withControlRules(policy, PolicyBlock.DEFAULTS, (controlId, index, rule) =>
          controlRuleId(policy.id, controlId, index, rule),
        ),
      ),
      caller,
    ),
  )
}

const idsByRule = (rules: readonly ManagedConfigV2.ToolPermissionRule[]) =>
  Object.fromEntries(rules.map((rule) => [`${rule.permission} ${rule.pattern} ${rule.action}`, rule.ruleId]))

const first = row(FIRST, {
  priority: 10,
  rules: [
    { ruleId: "019b0a52-7c00-7a3e-9d41-5b2f8c6e4a01", permission: "bash", pattern: "git *", action: "ask" },
    { ruleId: "019b0a52-7c00-7a3e-9d41-5b2f8c6e4a02", permission: "bash", pattern: "rm *", action: "deny" },
  ],
  controls: [PolicyCapabilities.newControl("block_network")],
})
const second = row(SECOND, {
  priority: 20,
  rules: [{ ruleId: "019b0a52-7c00-7a3e-9d41-5b2f8c6e4a03", permission: "webfetch", pattern: "*", action: "allow" }],
})

describe("rule ids in the managed config", () => {
  it("delivers every rule with an id the config contract accepts, and no id twice", () => {
    const rules = delivered([first, second])
    expect(rules.length).toBeGreaterThan(3)
    for (const rule of rules) expect(ManagedConfigV2.ToolPermissionRule.parse(rule)).toEqual(rule)
    expect(new Set(rules.map((rule) => rule.ruleId)).size).toBe(rules.length)
  })

  it("delivers the stored id of each custom rule and derives the control rules' ids", () => {
    const ids = idsByRule(delivered([first, second]))
    expect(ids["bash git * ask"]).toBe("019b0a52-7c00-7a3e-9d41-5b2f8c6e4a01")
    expect(ids["bash rm * deny"]).toBe("019b0a52-7c00-7a3e-9d41-5b2f8c6e4a02")
    expect(ids["webfetch * allow"]).toBe("019b0a52-7c00-7a3e-9d41-5b2f8c6e4a03")
    const expansion = legacyControlRules(PolicyCapabilities.newControl("block_network"))
    expect(expansion.length).toBeGreaterThan(0)
    expect(Object.values(ids)).toEqual(
      expect.arrayContaining(expansion.map((rule, index) => controlRuleId(FIRST, "block_network", index, rule))),
    )
  })

  it("keeps every id across rebuilds, priority changes, reorders, renames and edits of other rules", () => {
    const before = idsByRule(delivered([first, second]))
    expect(idsByRule(delivered([first, second]))).toEqual(before)
    expect(idsByRule(delivered([{ ...second, priority: 5 }, { ...first, priority: 30 }]))).toEqual(before)
    expect(idsByRule(delivered([{ ...first, name: "Renamed" }, second]))).toEqual(before)
    const edited = idsByRule(
      delivered([
        first,
        {
          ...second,
          rules: [
            ...second.rules,
            { ruleId: "019b0a52-7c00-7a3e-9d41-5b2f8c6e4a04", permission: "websearch", pattern: "*", action: "deny" },
          ],
        },
      ]),
    )
    expect(Object.fromEntries(Object.entries(edited).filter(([key]) => key in before))).toEqual(before)
  })

  it("derives a stable id for a stored rule that has none and for an older tool permission row", () => {
    const unnamed = row(FIRST, { rules: [{ permission: "bash", pattern: "*", action: "ask" }] })
    const toolRow = { id: "c3000000-0000-4000-8000-000000000001", roleId: ROLE, toolId: "edit", pattern: null, action: "ask", priority: 0 }
    const once = delivered([unnamed], [toolRow])
    expect(delivered([unnamed], [toolRow])).toEqual(once)
    expect(once.map((rule) => rule.permission)).toEqual(["edit", "bash"])
    expect(new Set(once.map((rule) => rule.ruleId)).size).toBe(2)
    expect(delivered([unnamed], [{ ...toolRow, action: "deny" }])[0]?.ruleId).not.toBe(once[0]?.ruleId)
  })

  it("never delivers one id twice even when stored data repeats it", () => {
    const repeated = "019b0a52-7c00-7a3e-9d41-5b2f8c6e4aff"
    const rules = delivered([
      row(FIRST, { priority: 1, rules: [{ ruleId: repeated, permission: "bash", pattern: "*", action: "ask" }] }),
      row(SECOND, { priority: 2, rules: [{ ruleId: repeated, permission: "read", pattern: "*", action: "allow" }] }),
    ])
    expect(rules[0]?.ruleId).toBe(repeated)
    expect(rules[1]?.ruleId).not.toBe(repeated)
    expect(ManagedConfigV2.ToolPermissionRule.parse(rules[1])).toEqual(rules[1] ?? {})
  })

  it("hands the gateway the same id the engine gets for the same rule", () => {
    const engine = idsByRule(delivered([second]))
    const gateway = policyRulesForTool("webfetch", orderedGatewayRules([], [second], caller))
    expect(gateway).toEqual([
      { ruleId: engine["webfetch * allow"], permission: "webfetch", pattern: "*", action: "allow" },
    ])
  })
})
