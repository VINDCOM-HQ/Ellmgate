import type { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"
import type { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"
import type { PolicyBlock } from "@vindcom/platform-core/schemas/policy-block"
import { PolicyCapabilities } from "@vindcom/platform-core/schemas/policy-capabilities"
import { PolicySurface } from "@vindcom/platform-core/schemas/policy-surface"
import type { PolicyCaller } from "#lib/policy-targeting.ts"
import { callerToolRules, type ScopedPolicyRow, type ScopedToolPermissionRow } from "#lib/server/policy-scope.ts"
import {
  resolveCallerControls,
  withControlRules,
  type ControlledPolicy,
  type ManagedControl,
} from "#lib/policy-controls/resolve.ts"
import { policyRules } from "#lib/server/agent-config/managed-config-mapping.ts"

type PolicyRule = ManagedConfigV2.PolicyRule
type ToolPolicy = GatewayCatalogueApi.ToolPolicy
type ToolPolicyRule = GatewayCatalogueApi.ToolPolicyRule

export type CallerPolicyRow = ScopedPolicyRow & ControlledPolicy

export type CallerPolicySources = {
  readonly toolPermissions: readonly ScopedToolPermissionRow[]
  readonly policies: readonly CallerPolicyRow[]
  readonly policyBlock: PolicyBlock.Settings
}

export type ResolvedCallerPolicy = {
  readonly toolPermissions: PolicyRule[]
  readonly controls: ManagedControl[]
  readonly policyBlock: PolicyBlock.Settings
}

const GATEWAY_SURFACE: PolicyCapabilities.SurfaceId = "gateway"
const NETWORK_PERMISSION = `${PolicyCapabilities.PERMISSION_PREFIX}network_outbound`
const EVERY_TOOL = "*"

export function resolveCallerPolicy(sources: CallerPolicySources, caller: PolicyCaller): ResolvedCallerPolicy {
  const expanded = sources.policies.map((policy) => withControlRules(policy, sources.policyBlock))
  return {
    toolPermissions: policyRules(callerToolRules(sources.toolPermissions, expanded, caller)),
    controls: resolveCallerControls(sources.policies, caller, sources.policyBlock),
    policyBlock: sources.policyBlock,
  }
}

function identity(rule: PolicyRule): Pick<ToolPolicyRule, "ruleId" | "onBlock"> {
  return {
    ...(rule.ruleId !== undefined ? { ruleId: rule.ruleId } : {}),
    ...(rule.onBlock !== undefined ? { onBlock: rule.onBlock } : {}),
  }
}

function networkIntentRule(rule: PolicyRule, position: number): ToolPolicyRule[] {
  if (rule.intent !== "network" || rule.permission !== EVERY_TOOL) return []
  return [
    {
      ...identity(rule),
      permission: NETWORK_PERMISSION,
      pattern: rule.urlPattern ?? rule.pattern,
      action: rule.action,
      position,
    },
  ]
}

function gatewayRule(rule: PolicyRule, position: number): ToolPolicyRule[] {
  if (rule.intent !== undefined) return networkIntentRule(rule, position)
  if (!PolicyCapabilities.appliesOn(PolicyCapabilities.ruleSurfaces(rule), GATEWAY_SURFACE)) return []
  return [{ ...identity(rule), permission: rule.permission, pattern: rule.pattern, action: rule.action, position }]
}

function appliesOnGateway(control: ManagedControl): boolean {
  return (
    PolicyCapabilities.isControl(control.id) &&
    PolicyCapabilities.appliesOn(PolicyCapabilities.controlSurfaces(control.id), GATEWAY_SURFACE)
  )
}

export function gatewayToolPolicy(resolved: ResolvedCallerPolicy): ToolPolicy {
  return {
    rules: resolved.toolPermissions.flatMap((rule, position) => gatewayRule(rule, position)),
    controls: resolved.controls.filter(appliesOnGateway),
    policyBlock: resolved.policyBlock,
  }
}

export function decideGatewayToolCall(
  policy: ToolPolicy,
  tool: PolicySurface.Tool,
  target: string,
  surface: PolicyCapabilities.SurfaceId = GATEWAY_SURFACE,
): PolicySurface.Decision {
  return PolicySurface.decide({ surface, tool, target, controls: policy.controls, rules: policy.rules })
}

export function gatewayToolWithheld(policy: ToolPolicy, tool: PolicySurface.Tool): boolean {
  return decideGatewayToolCall({ ...policy, rules: [] }, tool, "").action === "deny"
}
