import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { llmConfigTable } from "#schema"
import { readTenantField } from "#lib/server/secret-fields.ts"
import {
  pickTenantProviderCredential,
  type ProviderConfigPlain,
  type ResolvedProviderCredential,
} from "#lib/server/gateway/provider-credential-select.ts"
import { EditionLimitState } from "#lib/server/edition-limit-state.ts"

export type { ResolvedProviderCredential }

export interface ProviderCredentialLookup {
  providerConfigured: boolean
  credential: ResolvedProviderCredential | null
}

export async function resolveTenantProviderCredential(
  tenantId: string,
  providerId: string,
  modelId?: string,
): Promise<ProviderCredentialLookup> {
  const stored = await db()
    .select({
      id: llmConfigTable.id,
      modelId: llmConfigTable.modelId,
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
  const rows = await EditionLimitState.effectiveModelRows(tenantId, stored)

  const selected = modelId === undefined ? rows : rows.filter((row) => row.modelId === modelId)
  if (modelId !== undefined && selected.length !== 1) {
    return { providerConfigured: selected.length > 0, credential: null }
  }

  const open = (row: (typeof rows)[number]) =>
    readTenantField<ProviderConfigPlain>(row.providerConfigEnc, tenantId, {}, "llm_config.provider_config")
  const plains = await Promise.all(selected.map(open))
  const credential = pickTenantProviderCredential(providerId, plains)
  if (credential) return { providerConfigured: true, credential }
  if (modelId === undefined || plains.some((config) => config.ollamaTransport === "native" || config.ollamaCaPem)) {
    return { providerConfigured: selected.length > 0, credential: null }
  }

  const shared = await Promise.all(rows.filter((row) => row.modelId !== modelId).map(open))
  const legacy = shared.filter((config) => config.ollamaTransport !== "native" && !config.ollamaCaPem)
  return { providerConfigured: true, credential: pickTenantProviderCredential(providerId, legacy) }
}

export async function tenantProviderHasApiKey(tenantId: string, providerId: string): Promise<boolean> {
  const lookup = await resolveTenantProviderCredential(tenantId, providerId)
  return lookup.credential !== null
}
