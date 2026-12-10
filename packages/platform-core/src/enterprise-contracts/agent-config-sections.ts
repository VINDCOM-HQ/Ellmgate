import type { ManagedConfigSections } from "../config/managed-config-v2-sections"
import type { License } from "../schemas/license"
import type { ShadowAiCatalogue } from "../schemas/shadow-ai-catalogue"

export type AgentConfigSectionKey = ManagedConfigSections.ExtensionKey

type KnownAgentConfigSections = {
  readonly shadowAiCatalogue: ShadowAiCatalogue.Catalogue
}

export type AgentConfigSectionBody<K extends AgentConfigSectionKey> = K extends keyof KnownAgentConfigSections
  ? KnownAgentConfigSections[K]
  : ManagedConfigSections.ExtensionSection

export type AgentConfigSectionContribution<K extends AgentConfigSectionKey = AgentConfigSectionKey> = {
  readonly section: AgentConfigSectionBody<K> | undefined
  readonly etagPart: string
}

export type AgentConfigSectionProviderFor<K extends AgentConfigSectionKey> = {
  readonly key: K
  readonly feature: License.FeatureFlagKey
  contribution(tenantId: string): Promise<AgentConfigSectionContribution<K>>
}

export type AgentConfigSectionProvider =
  | { [K in keyof KnownAgentConfigSections]: AgentConfigSectionProviderFor<K> }[keyof KnownAgentConfigSections]
  | AgentConfigSectionProviderFor<AgentConfigSectionKey>

export type AgentConfigSectionSource = {
  readonly feature: License.FeatureFlagKey
  load(): Promise<AgentConfigSectionProvider>
}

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

export type PersonaDefaultsSource = () => Promise<PersonaDefaultsContribution>

export type AgentConfigExtensionsModule = {
  readonly sectionSources: readonly AgentConfigSectionSource[]
  readonly personaDefaultSources: readonly PersonaDefaultsSource[]
}
