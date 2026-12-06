import type { ManagedConfigSections } from "../config/managed-config-v2-sections"
import type { License } from "../schemas/license"

export type AgentConfigSectionKey = ManagedConfigSections.ExtensionKey

export type AgentConfigSectionContribution<K extends AgentConfigSectionKey = AgentConfigSectionKey> = {
  readonly section: ManagedConfigSections.Extensions[K] | undefined
  readonly etagPart: string
}

export type AgentConfigSectionProvider = {
  [K in AgentConfigSectionKey]: {
    readonly key: K
    readonly feature: License.FeatureFlagKey
    contribution(tenantId: string): Promise<AgentConfigSectionContribution<K>>
  }
}[AgentConfigSectionKey]

export type PersonaPermissionValue = string | Readonly<Record<string, string>>

export type PersonaPermissionSeed = Readonly<Record<string, PersonaPermissionValue>>

export type PersonaToolCategory = {
  readonly id: string
  readonly label: string
  readonly description: string
}

export type PersonaDefaultsContribution = {
  readonly toolCategories: readonly PersonaToolCategory[]
  readonly permissionSeeds: Readonly<Record<string, PersonaPermissionSeed>>
}
