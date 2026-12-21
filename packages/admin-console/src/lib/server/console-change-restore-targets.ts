import type { ConsoleRestore } from "./console-change-restore/target"
import { accessRestoreTargets } from "./console-change-restore/targets/access"
import { assistantRestoreTargets } from "./console-change-restore/targets/assistant"
import { aiPolicyRestoreTargets } from "./console-change-restore/targets/ai-policies"
import { elevatedExecutionRestoreTargets } from "./console-change-restore/targets/elevated-execution"
import { modelIdentityRestoreTargets } from "./console-change-restore/targets/models-identity"
import { personaRestoreTargets } from "./console-change-restore/targets/personas"
import { personaTargetingRestoreTargets } from "./console-change-restore/targets/persona-targeting"
import { policyRestoreTargets } from "./console-change-restore/targets/policies"
import { registryContentRestoreTargets } from "./console-change-restore/targets/registry-content"
import { settingsRestoreTargets } from "./console-change-restore/targets/settings"

export type RestoreTarget = ConsoleRestore.Target

const FAMILY_TARGETS: readonly RestoreTarget[] = [
  ...aiPolicyRestoreTargets,
  ...policyRestoreTargets,
  ...modelIdentityRestoreTargets,
  ...accessRestoreTargets,
  ...settingsRestoreTargets,
  ...personaRestoreTargets,
  ...personaTargetingRestoreTargets,
  ...registryContentRestoreTargets,
  ...elevatedExecutionRestoreTargets,
  ...assistantRestoreTargets,
]

const TARGETS: ReadonlyMap<string, RestoreTarget> = new Map(FAMILY_TARGETS.map((target) => [target.resource, target]))

export function restoreTarget(resource: string): RestoreTarget | null {
  return TARGETS.get(resource) ?? null
}

export function restorableResources(): readonly string[] {
  return [...TARGETS.keys()]
}

export function duplicateTargets(): readonly string[] {
  const resources = FAMILY_TARGETS.map((target) => target.resource)
  return resources.filter((resource, index) => resources.indexOf(resource) !== index)
}
