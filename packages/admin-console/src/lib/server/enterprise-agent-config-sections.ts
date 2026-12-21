import { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"
import { ManagedConfigSections } from "@vindcom/platform-core/config/managed-config-v2-sections"
import type {
  AgentConfigSectionContribution,
  AgentConfigSectionProvider,
  AgentConfigSectionSource,
} from "@vindcom/platform-core/enterprise-contracts/agent-config-sections"
import type { License } from "@vindcom/platform-core/schemas/license"
import { isEnterpriseEditionRequired } from "#lib/server/enterprise-loader.ts"
import { loadOptionalAgentConfigExtensions } from "#lib/server/enterprise/loaders/agent-config-extensions.ts"
import { loadShadowAi } from "#lib/server/enterprise/loaders/shadow-ai.ts"
import {
  getEffectiveLicenseContext,
  hasLicenseFeature,
  type EffectiveLicenseContext,
} from "#lib/server/license-features.ts"
import { logger } from "#lib/server/server-logger.ts"

export type { AgentConfigSectionSource }

export type FeatureLicensed = (feature: License.FeatureFlagKey) => boolean

export type EnterpriseAgentConfigSections = {
  readonly sections: ManagedConfigSections.Extensions
  readonly etagParts: readonly string[]
}

export const SEAM_AGENT_CONFIG_SOURCES: readonly AgentConfigSectionSource[] = [
  { feature: "shadowAi", load: async () => (await loadShadowAi()).agentConfig },
]

export async function enterpriseAgentConfigSources(): Promise<readonly AgentConfigSectionSource[]> {
  const extensions = await loadOptionalAgentConfigExtensions()
  return [...SEAM_AGENT_CONFIG_SOURCES, ...(extensions?.sectionSources ?? [])]
}

export const AGENT_CONFIG_ROUTE_KEYS = [
  "formatVersion",
  "version",
  "requiredEngineContract",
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
  "documents",
  "auditFingerprint",
  "auditRecording",
  "controls",
  "policyBlock",
  "elevatedExecution",
  "agentAvailability",
  "subagentPolicy",
  "improvementPolicy",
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
  sources?: readonly AgentConfigSectionSource[],
): Promise<EnterpriseAgentConfigSections> {
  const admitted = await resolveProviders(isLicensed, sources ?? (await enterpriseAgentConfigSources()))
  const contributions = await contributionsOf(tenantId, admitted)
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
  sources?: readonly AgentConfigSectionSource[],
): Promise<string[]> {
  const admitted = await resolveProviders(isLicensed, sources ?? (await enterpriseAgentConfigSources()))
  return etagPartsOf(await contributionsOf(tenantId, admitted))
}

export function featureLicensedBy(licenseCtx: EffectiveLicenseContext): FeatureLicensed {
  return (feature) => hasLicenseFeature(licenseCtx, feature)
}

export async function collectTenantEnterpriseAgentConfigEtagParts(tenantId: string): Promise<string[]> {
  const licenseCtx = await getEffectiveLicenseContext(tenantId)
  return collectEnterpriseAgentConfigEtagParts(tenantId, featureLicensedBy(licenseCtx))
}
