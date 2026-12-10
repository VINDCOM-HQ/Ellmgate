import type { Policy } from "@vindcom/platform-core/schemas/policy"
import { newRuleId, type RuleIdGenerator } from "./policy-rule-ids"

export type DefaultPolicyControl = {
  readonly id: string
  readonly version: number
  readonly params: Readonly<Record<string, unknown>>
}

export interface DefaultPolicy {
  readonly name: string
  readonly type: "tool_permission"
  readonly rules: readonly Policy.Rule[]
  readonly controls: readonly DefaultPolicyControl[]
  readonly priority: number
}

function protectFiles(pathPattern: string): Policy.Rule[] {
  return (["write", "delete"] as const).map((intent) => ({
    permission: "*",
    pattern: "*",
    intent,
    pathPattern,
    action: "deny" as const,
  }))
}

export const DEFAULT_POLICIES: readonly DefaultPolicy[] = [
  {
    name: "Block destructive commands",
    type: "tool_permission",
    rules: [],
    controls: [{ id: "block_destructive", version: 1, params: {} }],
    priority: 100,
  },
  {
    name: "Protect environment files",
    type: "tool_permission",
    rules: [
      ...protectFiles("*.env.*"),
      { permission: "*", pattern: "*", intent: "read", pathPattern: "*.env", action: "ask" },
    ],
    controls: [{ id: "protect_sensitive_files", version: 1, params: { groups: ["env"] } }],
    priority: 90,
  },
  {
    name: "Allow all standard tools",
    type: "tool_permission",
    rules: [{ permission: "*", pattern: "*", action: "allow" }],
    controls: [],
    priority: 0,
  },
]

export function defaultPolicyRows(tenantId: string, generate: RuleIdGenerator = newRuleId) {
  return DEFAULT_POLICIES.map((policy) => ({
    tenantId,
    name: policy.name,
    type: policy.type,
    rules: policy.rules.map((rule) => ({ ...rule, ruleId: generate() })),
    controls: policy.controls.map((control) => ({ ...control, params: { ...control.params } })),
    priority: policy.priority,
    enabled: true,
  }))
}
