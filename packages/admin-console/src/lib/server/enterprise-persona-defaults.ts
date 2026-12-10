import type {
  PersonaDefaultsContribution,
  PersonaDefaultsSource,
  PersonaPermissionValue,
  PersonaToolCategory,
} from "@vindcom/platform-core/enterprise-contracts/agent-config-sections"
import { isEnterpriseEditionRequired } from "#lib/server/enterprise-loader.ts"
import { loadOptionalAgentConfigExtensions } from "#lib/server/enterprise/loaders/agent-config-extensions.ts"

export type { PersonaDefaultsSource }

export type PersonaPermission = Record<string, PersonaPermissionValue>

export async function enterprisePersonaDefaultSources(): Promise<readonly PersonaDefaultsSource[]> {
  return (await loadOptionalAgentConfigExtensions())?.personaDefaultSources ?? []
}

async function loadContribution(source: PersonaDefaultsSource): Promise<PersonaDefaultsContribution | null> {
  try {
    return await source()
  } catch (error) {
    if (isEnterpriseEditionRequired(error)) return null
    throw error
  }
}

export async function loadEnterprisePersonaDefaults(
  sources?: readonly PersonaDefaultsSource[],
): Promise<PersonaDefaultsContribution[]> {
  const contributions = await Promise.all((sources ?? (await enterprisePersonaDefaultSources())).map(loadContribution))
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
  sources?: readonly PersonaDefaultsSource[],
): Promise<PersonaToolCategory[]> {
  return mergePersonaToolCategories(communityIds, await loadEnterprisePersonaDefaults(sources))
}
