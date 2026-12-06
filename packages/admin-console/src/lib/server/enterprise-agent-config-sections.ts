import { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"
import { ManagedConfigSections } from "@vindcom/platform-core/config/managed-config-v2-sections"
import type {
  AgentConfigSectionContribution,
  AgentConfigSectionProvider,
} from "@vindcom/platform-core/enterprise-contracts/agent-config-sections"
import type { License } from "@vindcom/platform-core/schemas/license"
import { isEnterpriseEditionRequired, loadHiveMindConsole } from "#lib/server/enterprise-loader.ts"
import {
  getEffectiveLicenseContext,
  hasLicenseFeature,
  type EffectiveLicenseContext,
} from "#lib/server/license-features.ts"
import { logger } from "#lib/server/server-logger.ts"

export type AgentConfigSectionSource = {
  readonly feature: License.FeatureFlagKey
  load(): Promise<AgentConfigSectionProvider>
}

export type FeatureLicensed = (feature: License.FeatureFlagKey) => boolean

export type EnterpriseAgentConfigSections = {
  readonly sections: ManagedConfigSections.Extensions
  readonly etagParts: readonly string[]
}

export const ENTERPRISE_AGENT_CONFIG_SOURCES: readonly AgentConfigSectionSource[] = [
  { feature: "hiveMind", load: async () => (await loadHiveMindConsole()).agentConfig },
]

export const AGENT_CONFIG_ROUTE_KEYS = [
  "formatVersion",
  "version",
  "licenseBlockedReason",
  "toolPermissions",
  "approvedModels",
  "providerDefaults",
  "enabledProviders",
  "gateway",
  "personas",
  "defaultAgents",
  "disabledNativeAgents",
  "effortPolicy",
  "mcpServers",
  "declarativePlugins",
  "managedSkills",
  "commands",
  "memory",
  "memoryPolicy",
  "webSearch",
  "usageLimits",
  "modelPricing",
  "security",
  "sandbox",
  "advisor",
  "agentsMd",
  "sessionExports",
  "networkProxy",
  "trustedCaCertificates",
  "configTtlHours",
  "sessionTimeouts",
  "logging",
  "extensions",
] as const satisfies readonly (keyof ManagedConfigV2.Body)[]

export type AgentConfigRouteKey = (typeof AGENT_CONFIG_ROUTE_KEYS)[number]

export const COMMUNITY_AGENT_CONFIG_KEYS: ReadonlySet<string> = new Set([
  ...AGENT_CONFIG_ROUTE_KEYS,
  ...ManagedConfigV2.RETIRED_KEYS,
])

async function loadLicensedProvider(
  source: AgentConfigSectionSource,
  isLicensed: FeatureLicensed,
): Promise<AgentConfigSectionProvider | null> {
  if (!isLicensed(source.feature)) return null
  try {
    const provider = await source.load()
    if (provider.feature !== source.feature || !isLicensed(provider.feature)) return null
    return provider
  } catch (error) {
    if (isEnterpriseEditionRequired(error)) return null
    throw error
  }
}

function admitProviders(candidates: readonly (AgentConfigSectionProvider | null)[]): AgentConfigSectionProvider[] {
  return candidates.reduce<AgentConfigSectionProvider[]>((admitted, provider) => {
    if (!provider) return admitted
    if (COMMUNITY_AGENT_CONFIG_KEYS.has(provider.key)) {
      logger.warn("enterprise agent config section refused", { key: provider.key, reason: "reserved_key" })
      return admitted
    }
    if (admitted.some((existing) => existing.key === provider.key)) {
      logger.warn("enterprise agent config section refused", { key: provider.key, reason: "duplicate_key" })
      return admitted
    }
    return [...admitted, provider]
  }, [])
}

async function resolveProviders(
  isLicensed: FeatureLicensed,
  sources: readonly AgentConfigSectionSource[],
): Promise<AgentConfigSectionProvider[]> {
  const candidates = await Promise.all(sources.map((source) => loadLicensedProvider(source, isLicensed)))
  return admitProviders(candidates).sort((a, b) => a.key.localeCompare(b.key))
}

async function contributionsOf(
  tenantId: string,
  providers: readonly AgentConfigSectionProvider[],
): Promise<(AgentConfigSectionContribution & { readonly key: string })[]> {
  return Promise.all(
    providers.map(async (provider) => ({ key: provider.key, ...(await provider.contribution(tenantId)) })),
  )
}

function etagPartsOf(contributions: readonly { readonly key: string; readonly etagPart: string }[]): string[] {
  return contributions.map((contribution) => `${contribution.key}:${contribution.etagPart}`)
}

export async function collectEnterpriseAgentConfigSections(
  tenantId: string,
  isLicensed: FeatureLicensed,
  sources: readonly AgentConfigSectionSource[] = ENTERPRISE_AGENT_CONFIG_SOURCES,
): Promise<EnterpriseAgentConfigSections> {
  const contributions = await contributionsOf(tenantId, await resolveProviders(isLicensed, sources))
  const delivered = Object.fromEntries(
    contributions
      .filter((contribution) => contribution.section !== undefined)
      .map((contribution) => [contribution.key, contribution.section] as const),
  )
  const sections = ManagedConfigSections.Extensions.safeParse(delivered)
  if (!sections.success) {
    logger.warn("enterprise agent config sections refused", { reason: "invalid_shape" })
  }
  return { sections: sections.success ? sections.data : {}, etagParts: etagPartsOf(contributions) }
}

export async function collectEnterpriseAgentConfigEtagParts(
  tenantId: string,
  isLicensed: FeatureLicensed,
  sources: readonly AgentConfigSectionSource[] = ENTERPRISE_AGENT_CONFIG_SOURCES,
): Promise<string[]> {
  return etagPartsOf(await contributionsOf(tenantId, await resolveProviders(isLicensed, sources)))
}

export function featureLicensedBy(licenseCtx: EffectiveLicenseContext): FeatureLicensed {
  return (feature) => hasLicenseFeature(licenseCtx, feature)
}

export async function collectTenantEnterpriseAgentConfigEtagParts(tenantId: string): Promise<string[]> {
  const licenseCtx = await getEffectiveLicenseContext(tenantId)
  return collectEnterpriseAgentConfigEtagParts(tenantId, featureLicensedBy(licenseCtx))
}
