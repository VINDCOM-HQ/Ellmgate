import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { llmConfigTable } from "#schema"
import { readTenantField } from "#lib/server/secret-fields.ts"
import {
  pickTenantProviderCredential,
  type ProviderConfigPlain,
  type ResolvedProviderCredential,
} from "#lib/server/gateway/provider-credential-select.ts"

export type { ResolvedProviderCredential }

export interface ProviderCredentialLookup {
  providerConfigured: boolean
  credential: ResolvedProviderCredential | null
}

export async function resolveTenantProviderCredential(
  tenantId: string,
  providerId: string,
): Promise<ProviderCredentialLookup> {
  const rows = await db()
    .select({
      providerConfigEnc: llmConfigTable.providerConfigEnc,
    })
    .from(llmConfigTable)
    .where(
      and(
        eq(llmConfigTable.tenantId, tenantId),
        eq(llmConfigTable.providerId, providerId),
        eq(llmConfigTable.enabled, true),
      ),
    )

  const plains = await Promise.all(
    rows.map((row) =>
      readTenantField<ProviderConfigPlain>(row.providerConfigEnc, tenantId, {}, "llm_config.provider_config"),
    ),
  )
  const credential = pickTenantProviderCredential(providerId, plains)
  if (credential) return { providerConfigured: true, credential }

  return { providerConfigured: rows.length > 0, credential: null }
}

export async function tenantProviderHasApiKey(tenantId: string, providerId: string): Promise<boolean> {
  const lookup = await resolveTenantProviderCredential(tenantId, providerId)
  return lookup.credential !== null
}
