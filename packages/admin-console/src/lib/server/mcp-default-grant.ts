import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { MCP_GRANT_POLICY_VERSION, mcpServerGrantTable } from "#schema"

export const MCP_UNPINNED_CATALOGUE_HASH = "0".repeat(64)

export const MCP_TENANT_DEFAULT_GRANT_REASON = "Configured in the Admin Console, so available to this tenant"

const CATALOGUE_HASH_PATTERN = /^[a-f0-9]{64}$/

export interface McpCataloguePin {
  readonly hash: string
  readonly version: number
}

export function resolveSeedCataloguePin(input: {
  catalogueHash: string | null
  catalogueVersion: number | null
}): McpCataloguePin {
  const usable = input.catalogueHash !== null && CATALOGUE_HASH_PATTERN.test(input.catalogueHash)
  return {
    hash: usable && input.catalogueHash !== null ? input.catalogueHash : MCP_UNPINNED_CATALOGUE_HASH,
    version: input.catalogueVersion ?? 0,
  }
}

export async function seedTenantDefaultServerGrant(input: {
  tenantId: string
  mcpServerId: string
  createdBy: string | null
  createdByEmail: string | null
  cataloguePin?: McpCataloguePin
}): Promise<void> {
  const pin = input.cataloguePin ?? resolveSeedCataloguePin({ catalogueHash: null, catalogueVersion: null })

  await db()
    .insert(mcpServerGrantTable)
    .values({
      tenantId: input.tenantId,
      mcpServerId: input.mcpServerId,
      principalType: "tenant_default",
      principalUserId: null,
      principalRoleId: null,
      principalDepartmentId: null,
      principalAgentPersonaId: null,
      principalIntegrationAccessKeyId: null,
      effect: "allow",
      pinnedCatalogueHash: pin.hash,
      pinnedCatalogueVersion: pin.version,
      enabled: true,
      policyVersion: MCP_GRANT_POLICY_VERSION,
      reason: MCP_TENANT_DEFAULT_GRANT_REASON,
      createdBy: input.createdBy,
      createdByEmail: input.createdByEmail,
    })
    .onConflictDoNothing()
}

export async function advanceTenantDefaultCataloguePin(input: {
  tenantId: string
  mcpServerId: string
  catalogueHash: string
  catalogueVersion: number
}): Promise<void> {
  if (!CATALOGUE_HASH_PATTERN.test(input.catalogueHash)) return

  await db()
    .update(mcpServerGrantTable)
    .set({ pinnedCatalogueHash: input.catalogueHash, pinnedCatalogueVersion: input.catalogueVersion })
    .where(
      and(
        eq(mcpServerGrantTable.tenantId, input.tenantId),
        eq(mcpServerGrantTable.mcpServerId, input.mcpServerId),
        eq(mcpServerGrantTable.principalType, "tenant_default"),
        eq(mcpServerGrantTable.effect, "allow"),
      ),
    )
}
