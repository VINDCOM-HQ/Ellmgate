import { eq } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { webSearchPolicyTable } from "#schema"
import { WebSearchPolicy } from "@vindcom/platform-core/schemas/web-search-policy"
import { resolveManagedWebSearchPacks, toManagedWebSearchPolicy } from "./web-search-managed"

const UNCONFIGURED: WebSearchPolicy.Managed = {
  mode: "blocklist",
  blockedDomains: [],
  allowedDomains: [],
  blockedCategories: [],
  categoryPack: null,
  threatFeedPack: null,
  enabled: true,
  enforcement: "enforce",
  recordSearchTerms: false,
  allowLocalServices: true,
}

export async function resolveWebAccessPolicy(tenantId: string): Promise<WebSearchPolicy.Managed> {
  const [row] = await withTenantDbTransaction(tenantId, async (tx) =>
    tx
      .select({
        mode: webSearchPolicyTable.mode,
        blockedDomains: webSearchPolicyTable.blockedDomains,
        blockedCategories: webSearchPolicyTable.blockedCategories,
        allowedDomains: webSearchPolicyTable.allowedDomains,
        enabled: webSearchPolicyTable.enabled,
        enforcement: webSearchPolicyTable.enforcement,
        recordSearchTerms: webSearchPolicyTable.recordSearchTerms,
        allowLocalServices: webSearchPolicyTable.allowLocalServices,
      })
      .from(webSearchPolicyTable)
      .where(eq(webSearchPolicyTable.tenantId, tenantId))
      .limit(1),
  )

  const packs = await resolveManagedWebSearchPacks(tenantId)
  if (!row) {
    return { ...UNCONFIGURED, categoryPack: packs.categoryPack, threatFeedPack: packs.threatFeedPack }
  }

  return toManagedWebSearchPolicy(row, packs)
}
