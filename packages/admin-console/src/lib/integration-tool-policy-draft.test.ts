import { describe, expect, test } from "bun:test"
import { clientToolInventory, effectiveToolRules, stageToolRule, unconfiguredClientTools, type ToolRule } from "./integration-tool-policy-draft"

const blocked: ToolRule = { id: "rule", capabilityKind: "client_function", capabilityNameNormalised: "write", isAllowed: false, enabled: true }

describe("client tool policy drafts", () => {
  test("blocks directly without an intervening allowance or saved mutation", () => {
    const saved: ToolRule[] = []
    const changes = stageToolRule([], { capabilityKind: "client_function", capabilityName: "write", isAllowed: false })
    expect(saved).toEqual([])
    expect(changes).toHaveLength(1)
    expect(effectiveToolRules(saved, changes)[0]?.isAllowed).toBe(false)
    expect(unconfiguredClientTools([{ name: "write" }], effectiveToolRules(saved, changes))).toEqual([])
    expect(effectiveToolRules(saved, [])).toEqual([])
  })
  test("saved blocks survive observation expiry and are not duplicated on rediscovery", () => {
    expect(effectiveToolRules([blocked], [])).toEqual([blocked])
    expect(unconfiguredClientTools([], [blocked])).toEqual([])
    expect(unconfiguredClientTools([{ name: "write" }, { name: "read" }], [blocked])).toEqual([{ name: "read" }])
    expect(effectiveToolRules([blocked], [])[0]?.isAllowed).toBe(false)
  })
  test("changing a decision replaces the draft and preserves one configured row", () => {
    const allow = stageToolRule([], { capabilityKind: "client_function", capabilityName: "write", isAllowed: true })
    const changes = stageToolRule(allow, { capabilityKind: "client_function", capabilityName: "write", isAllowed: false })
    expect(changes).toHaveLength(1)
    expect(effectiveToolRules([blocked], changes)).toEqual([blocked])
  })
})

test("inventory defaults to unblocked, preserves blocks after expiry and applies draft unblock", () => {
  const observed = Array.from({ length: 15 }, (_, index) => ({ name: index === 0 ? "write" : `tool_${index}` }))
  expect(clientToolInventory(observed, [blocked]).filter((tool) => !tool.blocked)).toHaveLength(14)
  expect(clientToolInventory([...observed, { name: "new_tool" }], [blocked]).filter((tool) => !tool.blocked)).toHaveLength(15)
  expect(clientToolInventory([], [blocked])).toEqual([{ name: "write", blocked: true }])
  const draft = effectiveToolRules([blocked], [{ capabilityKind: "client_function", capabilityName: "write", isAllowed: true }])
  expect(clientToolInventory(observed, draft).every((tool) => !tool.blocked)).toBe(true)
  expect(clientToolInventory([], draft)).toEqual([])
  expect(clientToolInventory([{ name: "write" }, { name: "write" }, { name: "Write" }], [blocked])).toEqual([{ name: "Write", blocked: false }, { name: "write", blocked: true }])
})

test("unrelated clients can discover, block and unblock their own unique tools without a built-in catalogue", () => {
  for (const name of ["catalog_one", "dispatch_two"]) {
    const observed = [{ name }, { name: "inspect" }]
    const selected = clientToolInventory(observed, []).find((tool) => tool.name === name)!
    const deny = stageToolRule([], { capabilityKind: "client_function", capabilityName: selected.name, isAllowed: false })
    const saved = effectiveToolRules([], deny)
    expect(clientToolInventory([], saved)).toEqual([{ name, blocked: true }])
    expect(clientToolInventory(observed, saved)).toContainEqual({ name: "inspect", blocked: false })
    const unblock = stageToolRule([], { capabilityKind: "client_function", capabilityName: name, isAllowed: true })
    expect(clientToolInventory(observed, effectiveToolRules(saved, unblock))).toEqual(clientToolInventory(observed, []))
    expect(clientToolInventory(observed, saved)).toContainEqual({ name, blocked: true })
  }
})
