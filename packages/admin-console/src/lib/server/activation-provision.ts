import { eq } from "drizzle-orm"
import { db } from "#db"
import { tenantTable } from "#schema"
import { selfRegisterActivationTenant } from "#lib/server/activation-client.ts"
import { getOrCreateActivationRegistrationToken } from "#lib/server/activation-registration.ts"
import { openTenantCredential, sealTenantCredential } from "#lib/server/tenant-credential-seal.ts"

const TENANT_API_KEY_FIELD = "tenant_api_key" as const

async function loadTenantApiKeyEnc(tenantId: string): Promise<{ tenantApiKeyEnc: string | null } | null> {
  const [tenant] = await db()
    .select({ tenantApiKeyEnc: tenantTable.tenantApiKeyEnc })
    .from(tenantTable)
    .where(eq(tenantTable.id, tenantId))
    .limit(1)
  return tenant ?? null
}

async function registerAndStoreTenantApiKey(params: {
  tenantId: string
  tenantName: string
  activationServerUrl: string
}): Promise<{ apiKey: string }> {
  const registrationToken = await getOrCreateActivationRegistrationToken(params.tenantId)
  const registered = await selfRegisterActivationTenant({
    activationServerUrl: params.activationServerUrl,
    tenantId: params.tenantId,
    tenantName: params.tenantName,
    registrationToken,
  })

  const sealed = await sealTenantCredential(registered.tenantApiKey, {
    tenantId: params.tenantId,
    field: TENANT_API_KEY_FIELD,
  })
  await db().update(tenantTable).set({ tenantApiKeyEnc: sealed }).where(eq(tenantTable.id, params.tenantId))

  return { apiKey: registered.tenantApiKey }
}

export async function resolveTenantActivationApiKey(params: {
  tenantId: string
  tenantName: string
  activationServerUrl: string
}): Promise<{ apiKey: string }> {
  const tenant = await loadTenantApiKeyEnc(params.tenantId)
  if (!tenant) {
    throw new Error("Tenant not found")
  }

  if (tenant.tenantApiKeyEnc) {
    const apiKey = await openTenantCredential(tenant.tenantApiKeyEnc, {
      tenantId: params.tenantId,
      field: TENANT_API_KEY_FIELD,
    })
    return { apiKey }
  }

  return registerAndStoreTenantApiKey(params)
}

export async function refreshTenantActivationApiKey(params: {
  tenantId: string
  tenantName: string
  activationServerUrl: string
}): Promise<{ apiKey: string }> {
  return registerAndStoreTenantApiKey(params)
}
