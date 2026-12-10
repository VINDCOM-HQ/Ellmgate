import { PolicyCapabilities } from "@vindcom/platform-core/schemas/policy-capabilities"
import type { PolicyAction } from "./policy-actions"
import type { PolicyRule } from "./permission-rules"

export const CAPABILITY_OPTIONS = PolicyCapabilities.CAPABILITIES

export function capabilityRules(ids: Iterable<string>, action: PolicyAction): PolicyRule[] {
  return PolicyCapabilities.capabilityRules([...ids], action)
}

function canonicalPermission(permission: string): string {
  const capability = PolicyCapabilities.capabilityOf(permission)
  return capability ? PolicyCapabilities.permissionOf(capability.id) : permission
}

function ruleKey(rule: PolicyRule): string {
  return [canonicalPermission(rule.permission), rule.pattern, rule.intent ?? "", rule.pathPattern ?? ""].join("\u0000")
}

export function mergeRules(
  existing: readonly PolicyRule[],
  additions: readonly PolicyRule[],
): { rules: PolicyRule[]; added: number } {
  const seen = new Set(existing.map(ruleKey))
  const fresh = additions.filter((rule) => {
    const key = ruleKey(rule)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  return { rules: [...existing, ...fresh], added: fresh.length }
}
