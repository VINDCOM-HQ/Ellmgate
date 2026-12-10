import { describe, expect, it } from "bun:test"
import { isUuidV7 } from "@vindcom/platform-core/http/request-id"
import { PolicyRuleId } from "@vindcom/platform-core/schemas/policy-rule-id"
import {
  assignRuleIds,
  carriesRuleIds,
  controlRuleId,
  deliveredRuleIds,
  derivedRuleId,
  distinctRuleIds,
  freshRuleIds,
  ruleContentKey,
  toolPermissionRuleId,
} from "./policy-rule-ids"

const UUID_V8 = /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function counter(prefix = "new"): () => string {
  const state = { next: 0 }
  return () => {
    state.next += 1
    return `${prefix}-${state.next}`
  }
}

const deny = { permission: "bash", pattern: "rm *", action: "deny" }
const ask = { permission: "bash", pattern: "git *", action: "ask" }
const allow = { permission: "read", pattern: "*", action: "allow" }

const stored = [
  { ...deny, ruleId: "rule-deny" },
  { ...ask, ruleId: "rule-ask" },
  { ...allow, ruleId: "rule-allow" },
]

const idsOf = (rules: readonly { readonly ruleId?: unknown }[]) => rules.map((rule) => rule.ruleId)

describe("assigning rule ids on save", () => {
  it("gives every new rule its own time-ordered id", () => {
    const { rules, problems } = assignRuleIds([deny, ask, { ...deny }], [])
    expect(problems).toEqual([])
    const ids = idsOf(rules)
    expect(ids.every((id) => typeof id === "string" && isUuidV7(id))).toBe(true)
    expect(new Set(ids).size).toBe(3)
    expect(rules.map(({ ruleId: _ruleId, ...rule }) => rule)).toEqual([deny, ask, deny])
  })

  it("keeps the ids of rules sent back unchanged, whatever their order", () => {
    const { rules, problems } = assignRuleIds(
      [stored[2], stored[0], stored[1]].flatMap((rule) => (rule ? [rule] : [])),
      stored,
      counter(),
    )
    expect(problems).toEqual([])
    expect(idsOf(rules)).toEqual(["rule-allow", "rule-deny", "rule-ask"])
  })

  it("keeps every other rule's id when one rule is edited, added or removed", () => {
    const edited = assignRuleIds(
      [stored[0] ?? deny, { ...ask, action: "deny", ruleId: "rule-ask" }, allow],
      stored,
      counter(),
    )
    expect(edited.problems).toEqual([])
    expect(idsOf(edited.rules)).toEqual(["rule-deny", "new-1", "rule-allow"])
    const added = assignRuleIds(
      [...stored, { permission: "webfetch", pattern: "*", action: "deny" }],
      stored,
      counter(),
    )
    expect(idsOf(added.rules)).toEqual(["rule-deny", "rule-ask", "rule-allow", "new-1"])
    const removed = assignRuleIds([stored[0] ?? deny, stored[2] ?? allow], stored, counter())
    expect(idsOf(removed.rules)).toEqual(["rule-deny", "rule-allow"])
  })

  it("recognises an unchanged rule sent without its id, one stored rule for each copy", () => {
    const twice = [
      { ...deny, ruleId: "first" },
      { ...deny, ruleId: "second" },
    ]
    const { rules } = assignRuleIds([deny, ask, deny, deny], twice, counter())
    expect(idsOf(rules)).toEqual(["first", "new-1", "second", "new-2"])
  })

  it("never hands a rule the id another rule in the request names", () => {
    const { rules } = assignRuleIds([deny, { ...ask, ruleId: "rule-deny" }], stored, counter())
    expect(idsOf(rules)).toEqual(["new-1", "new-2"])
  })

  it("reports a repeated id and an id the policy does not hold", () => {
    const repeated = assignRuleIds([stored[0] ?? deny, { ...allow, ruleId: "rule-deny" }], stored, counter())
    expect(repeated.problems).toEqual([{ index: 1, ruleId: "rule-deny", reason: "repeated" }])
    const foreign = assignRuleIds([{ ...deny, ruleId: "someone-elses" }], stored, counter())
    expect(foreign.problems).toEqual([{ index: 0, ruleId: "someone-elses", reason: "not_held" }])
    expect(assignRuleIds([{ ...deny, ruleId: "anything" }], [], counter()).problems).toHaveLength(1)
  })

  it("reads a missing pattern as every target when comparing", () => {
    expect(ruleContentKey({ permission: "bash", action: "deny" })).toBe(
      ruleContentKey({ permission: "bash", pattern: "*", action: "deny" }),
    )
    expect(ruleContentKey({ ...deny, onBlock: "end_turn", ruleId: "x" })).toBe(ruleContentKey(deny))
    expect(ruleContentKey({ ...deny, intent: "delete" })).not.toBe(ruleContentKey(deny))
  })
})

describe("fresh rule ids", () => {
  it("replaces whatever ids an imported or seeded permission rule carried", () => {
    const rules = freshRuleIds("tool", [{ ...deny, ruleId: "from-another-deployment" }, allow, "stray"], counter())
    expect(rules).toEqual([{ ...deny, ruleId: "new-1" }, { ...allow, ruleId: "new-2" }, "stray"])
  })

  it("leaves content filter and attachment rules alone", () => {
    expect(carriesRuleIds("content_filter")).toBe(false)
    expect(carriesRuleIds("attachment")).toBe(false)
    expect(carriesRuleIds("tool_permission")).toBe(true)
    const filter = [{ pattern: "secret" }]
    expect(freshRuleIds("content_filter", filter, counter())).toEqual(filter)
  })
})

describe("rule ids at delivery", () => {
  it("delivers stored ids and derives a stable one for a rule written without", () => {
    const policyId = "e1000000-0000-4000-8000-000000000011"
    const rules = [
      { ...deny, ruleId: "rule-deny" },
      ask,
      { ...allow, ruleId: "not valid" },
      { ...ask, ruleId: "rule-deny" },
    ]
    const first = deliveredRuleIds(policyId, rules)
    expect(deliveredRuleIds(policyId, rules)).toEqual(first)
    const ids = idsOf(first as { ruleId?: unknown }[])
    expect(ids[0]).toBe("rule-deny")
    expect(ids.slice(1).every((id) => typeof id === "string" && UUID_V8.test(id))).toBe(true)
    expect(new Set(ids).size).toBe(4)
    expect(deliveredRuleIds("e1000000-0000-4000-8000-000000000012", [ask])).not.toEqual(
      deliveredRuleIds(policyId, [ask]),
    )
  })

  it("derives control rule ids from the policy, the control, the position and the rule", () => {
    const policyId = "e1000000-0000-4000-8000-000000000011"
    const rule = { permission: "capability:file_delete", pattern: "*", action: "deny" as const }
    const id = controlRuleId(policyId, "no_delete", 0, rule)
    expect(UUID_V8.test(id)).toBe(true)
    expect(PolicyRuleId.isRuleId(id)).toBe(true)
    expect(controlRuleId(policyId, "no_delete", 0, { ...rule })).toBe(id)
    expect(controlRuleId(policyId, "no_delete", 0, { ...rule, onBlock: "end_turn" })).toBe(id)
    expect(
      new Set([
        id,
        controlRuleId("e1000000-0000-4000-8000-000000000012", "no_delete", 0, rule),
        controlRuleId(policyId, "block_destructive", 0, rule),
        controlRuleId(policyId, "no_delete", 1, rule),
        controlRuleId(policyId, "no_delete", 0, { ...rule, action: "ask" }),
      ]).size,
    ).toBe(5)
  })

  it("derives a tool permission row's id from the row and changes it when the row changes", () => {
    const row = {
      id: "c1000000-0000-4000-8000-000000000001",
      roleId: "r1",
      toolId: "bash",
      pattern: null,
      action: "ask",
    }
    expect(toolPermissionRuleId(row)).toBe(toolPermissionRuleId({ ...row }))
    expect(toolPermissionRuleId(row)).toBe(toolPermissionRuleId({ ...row, pattern: "*" }))
    expect(toolPermissionRuleId({ ...row, action: "deny" })).not.toBe(toolPermissionRuleId(row))
    expect(toolPermissionRuleId({ ...row, id: "c1000000-0000-4000-8000-000000000002" })).not.toBe(
      toolPermissionRuleId(row),
    )
  })

  it("never delivers the same id twice", () => {
    const rules = [
      { ruleId: "a", n: 1 },
      { ruleId: "b", n: 2 },
      { ruleId: "a", n: 3 },
      { ruleId: "a", n: 4 },
    ]
    const delivered = distinctRuleIds(rules)
    expect(delivered.map((rule) => rule.n)).toEqual([1, 2, 3, 4])
    expect(delivered[0]?.ruleId).toBe("a")
    expect(new Set(delivered.map((rule) => rule.ruleId)).size).toBe(4)
    expect(distinctRuleIds(rules)).toEqual(delivered)
  })

  it("derives version 8 UUIDs that fit the wire contract", () => {
    const id = derivedRuleId("x", "y")
    expect(UUID_V8.test(id)).toBe(true)
    expect(derivedRuleId("x", "y")).toBe(id)
    expect(derivedRuleId("xy")).not.toBe(id)
  })
})
