export type ToolRule = { id: string; capabilityKind: string; capabilityNameNormalised: string; isAllowed: boolean; enabled: boolean }
export type ToolRuleChange = { capabilityKind: string; capabilityName: string; isAllowed: boolean }

export function stageToolRule(changes: readonly ToolRuleChange[], change: ToolRuleChange): ToolRuleChange[] {
  return [...changes.filter((entry) => entry.capabilityKind !== change.capabilityKind || entry.capabilityName !== change.capabilityName), change]
}

export function effectiveToolRules(saved: readonly ToolRule[], changes: readonly ToolRuleChange[]): ToolRule[] {
  return changes.reduce<ToolRule[]>((rules, change) => {
    const existing = rules.find((rule) => rule.capabilityKind === change.capabilityKind && rule.capabilityNameNormalised === change.capabilityName)
    return [...rules.filter((rule) => rule !== existing), { id: existing?.id ?? `${change.capabilityKind}:${change.capabilityName}`, capabilityKind: change.capabilityKind, capabilityNameNormalised: change.capabilityName, isAllowed: change.isAllowed, enabled: true }]
  }, [...saved])
}

export function unconfiguredClientTools<T extends { name: string }>(observed: readonly T[], rules: readonly ToolRule[]): T[] {
  const configured = new Set(rules.filter((rule) => rule.capabilityKind === "client_function").map((rule) => rule.capabilityNameNormalised))
  return observed.filter((tool) => !configured.has(tool.name))
}

export function clientToolInventory(observed: readonly { name: string }[], rules: readonly ToolRule[]) {
  const blocked = new Set(rules.filter((rule) => rule.capabilityKind === "client_function" && rule.enabled && !rule.isAllowed).map((rule) => rule.capabilityNameNormalised))
  return [...new Set([...observed.map((tool) => tool.name), ...blocked])].sort().map((name) => ({ name, blocked: blocked.has(name) }))
}
