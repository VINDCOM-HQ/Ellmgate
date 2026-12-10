import type { Policy } from "@vindcom/platform-core/schemas/policy"
import { PolicyCapabilities } from "@vindcom/platform-core/schemas/policy-capabilities"

export type ExpandableControl = { readonly id: string; readonly params?: Readonly<Record<string, unknown>> }

type Control = PolicyCapabilities.Control

function chosenGroups(params: Readonly<Record<string, unknown>> | undefined): string[] {
  const groups = params?.groups
  if (!Array.isArray(groups)) return []
  const known = new Set(PolicyCapabilities.SENSITIVE_FILES.map((file) => file.id))
  return groups.filter((group): group is string => typeof group === "string" && known.has(group))
}

function allowListCapabilities(control: Control): readonly string[] {
  return PolicyCapabilities.PRESETS.find((preset) => preset.id === control.id)?.capabilities ?? control.capabilities
}

function bundleCapabilities(control: Control): readonly string[] {
  const included = control.includes.flatMap((id) => PolicyCapabilities.expandControl(id))
  return [...new Set(included.filter((member) => member.action === "deny").flatMap((member) => member.capabilities))]
}

function capabilityRules(capabilities: readonly string[], action: Policy.Action): Policy.Rule[] {
  return PolicyCapabilities.capabilityRules(capabilities.filter(PolicyCapabilities.isCapability), action)
}

export function legacyControlRules(stored: ExpandableControl): Policy.Rule[] {
  const control = PolicyCapabilities.controlOf(stored.id)
  if (!control) return []
  switch (control.kind) {
    case "tool_off":
      return control.tools.map((tool) => ({ permission: tool, pattern: "*", action: "deny" }))
    case "allow_list":
      return capabilityRules(allowListCapabilities(control), "deny")
    case "bundle":
      return capabilityRules(bundleCapabilities(control), "deny")
    case "path_deny":
      return chosenGroups(stored.params).flatMap((group) => PolicyCapabilities.sensitiveFileRules(group, control.action))
    case "capability_deny":
    case "capability_ask":
      return capabilityRules(control.capabilities, control.action)
  }
}
