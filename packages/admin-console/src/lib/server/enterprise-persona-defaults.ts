import type {
  PersonaDefaultsContribution,
  PersonaPermissionValue,
  PersonaToolCategory,
} from "@vindcom/platform-core/enterprise-contracts/agent-config-sections"
import { isEnterpriseEditionRequired, loadHiveMindConsole } from "#lib/server/enterprise-loader.ts"

export type PersonaDefaultsSource = () => Promise<PersonaDefaultsContribution>

export type PersonaPermission = Record<string, PersonaPermissionValue>

export const ENTERPRISE_PERSONA_DEFAULT_SOURCES: readonly PersonaDefaultsSource[] = [
  async () => (await loadHiveMindConsole()).personaDefaults,
]

async function loadContribution(source: PersonaDefaultsSource): Promise<PersonaDefaultsContribution | null> {
  try {
    return await source()
  } catch (error) {
    if (isEnterpriseEditionRequired(error)) return null
    throw error
  }
}

export async function loadEnterprisePersonaDefaults(
  sources: readonly PersonaDefaultsSource[] = ENTERPRISE_PERSONA_DEFAULT_SOURCES,
): Promise<PersonaDefaultsContribution[]> {
  const contributions = await Promise.all(sources.map(loadContribution))
  return contributions.filter((contribution): contribution is PersonaDefaultsContribution => contribution !== null)
}

export function applyPersonaPermissionDefaults(
  personaName: string,
  permission: Readonly<PersonaPermission>,
  contributions: readonly PersonaDefaultsContribution[],
): PersonaPermission {
  return contributions.reduce<PersonaPermission>(
    (merged, contribution) => {
      const seed = contribution.permissionSeeds[personaName] ?? {}
      const additions = Object.entries(seed).filter(([key]) => !Object.hasOwn(merged, key))
      return { ...merged, ...Object.fromEntries(additions) }
    },
    { ...permission },
  )
}

export function mergePersonaToolCategories(
  communityIds: readonly string[],
  contributions: readonly PersonaDefaultsContribution[],
): PersonaToolCategory[] {
  return contributions
    .flatMap((contribution) => contribution.toolCategories)
    .reduce<PersonaToolCategory[]>((merged, category) => {
      if (communityIds.includes(category.id) || merged.some((existing) => existing.id === category.id)) return merged
      return [...merged, { id: category.id, label: category.label, description: category.description }]
    }, [])
}

export async function loadEnterprisePersonaToolCategories(
  communityIds: readonly string[],
  sources: readonly PersonaDefaultsSource[] = ENTERPRISE_PERSONA_DEFAULT_SOURCES,
): Promise<PersonaToolCategory[]> {
  return mergePersonaToolCategories(communityIds, await loadEnterprisePersonaDefaults(sources))
}
