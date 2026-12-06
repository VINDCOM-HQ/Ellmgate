import { WebSearchPolicy } from "@vindcom/platform-core/schemas/web-search-policy"
import { bundledCategoryPackRef } from "./web-category-bundle"
import { threatFeedPackRef, threatFeedsLicensed } from "./web-threat-feeds/runtime"

export interface WebSearchPolicyRowFields {
  mode: string
  blockedDomains: string[] | null
  blockedCategories: string[] | null
  allowedDomains: string[] | null
  enabled: boolean
  enforcement: string | null
  recordSearchTerms: boolean | null
  allowLocalServices: boolean | null
}

export type ManagedWebSearchPacks = WebSearchPolicy.ManagedPacks

export function toManagedWebSearchPolicy(
  row: WebSearchPolicyRowFields,
  packs: ManagedWebSearchPacks = WebSearchPolicy.NO_PACKS,
): WebSearchPolicy.Managed {
  return {
    mode: row.mode === "allowlist" ? "allowlist" : "blocklist",
    blockedDomains: WebSearchPolicy.normalizeDomainList(row.blockedDomains ?? []),
    allowedDomains: WebSearchPolicy.normalizeDomainList(row.allowedDomains ?? []),
    blockedCategories: WebSearchPolicy.normalizeCategories(row.blockedCategories),
    categoryPack: packs.categoryPack,
    threatFeedPack: packs.threatFeedPack,
    enabled: row.enabled,
    enforcement: row.enforcement === "observe" ? "observe" : "enforce",
    recordSearchTerms: row.recordSearchTerms === true,
    allowLocalServices: row.allowLocalServices !== false,
  }
}

export async function resolveManagedWebSearchPacks(
  tenantId: string,
  threatFeedsLicensedForTenant?: boolean,
): Promise<ManagedWebSearchPacks> {
  const licensed = threatFeedsLicensedForTenant ?? (await threatFeedsLicensed(tenantId))
  const [categoryPack, threatFeedPack] = await Promise.all([
    bundledCategoryPackRef(),
    threatFeedPackRef(tenantId, licensed),
  ])
  return { categoryPack, threatFeedPack }
}

export function managedWebSearchFromRows(
  rows: readonly WebSearchPolicyRowFields[],
  packs: ManagedWebSearchPacks = WebSearchPolicy.NO_PACKS,
): WebSearchPolicy.Managed | undefined {
  const [row] = rows
  return row ? toManagedWebSearchPolicy(row, packs) : undefined
}

export type AgentWebSearchPolicy = WebSearchPolicy.Managed

export function toAgentWebSearchPolicy(managed: WebSearchPolicy.Managed): AgentWebSearchPolicy {
  return {
    mode: managed.mode,
    blockedDomains: managed.blockedDomains,
    allowedDomains: managed.allowedDomains,
    blockedCategories: managed.blockedCategories,
    categoryPack: managed.categoryPack,
    threatFeedPack: managed.threatFeedPack,
    enabled: managed.enabled,
    enforcement: managed.enforcement,
    recordSearchTerms: managed.recordSearchTerms,
    allowLocalServices: managed.allowLocalServices,
  }
}

export function agentWebSearchFromRows(
  rows: readonly WebSearchPolicyRowFields[],
  packs: ManagedWebSearchPacks = WebSearchPolicy.NO_PACKS,
): AgentWebSearchPolicy | undefined {
  const managed = managedWebSearchFromRows(rows, packs)
  return managed ? toAgentWebSearchPolicy(managed) : undefined
}
