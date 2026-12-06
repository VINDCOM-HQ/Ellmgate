import { and, eq, isNull } from "drizzle-orm"
import { db } from "#db"
import { tenantTable } from "#schema"
import { generateActivationRegistrationToken } from "#lib/server/activation-registration-token.ts"
import { openTenantCredential, sealTenantCredential } from "#lib/server/tenant-credential-seal.ts"

export { generateActivationRegistrationToken } from "#lib/server/activation-registration-token.ts"

const REGISTRATION_TOKEN_FIELD = "activation_registration_token" as const

async function loadRegistrationTokenEnc(tenantId: string): Promise<{ tokenEnc: string | null } | null> {
  const [tenant] = await db()
    .select({ tokenEnc: tenantTable.activationRegistrationTokenEnc })
    .from(tenantTable)
    .where(eq(tenantTable.id, tenantId))
    .limit(1)
  return tenant ?? null
}

async function storeNewRegistrationToken(tenantId: string): Promise<string | null> {
  const token = generateActivationRegistrationToken()
  const sealed = await sealTenantCredential(token, { tenantId, field: REGISTRATION_TOKEN_FIELD })
  const updated = await db()
    .update(tenantTable)
    .set({ activationRegistrationTokenEnc: sealed })
    .where(and(eq(tenantTable.id, tenantId), isNull(tenantTable.activationRegistrationTokenEnc)))
    .returning({ id: tenantTable.id })
  return updated.length > 0 ? token : null
}

export async function mintActivationRegistrationTokenForTenant(tenantId: string): Promise<string | null> {
  const tenant = await loadRegistrationTokenEnc(tenantId)
  if (!tenant || tenant.tokenEnc) {
    return null
  }
  return storeNewRegistrationToken(tenantId)
}

export async function getOrCreateActivationRegistrationToken(tenantId: string): Promise<string> {
  const tenant = await loadRegistrationTokenEnc(tenantId)
  if (!tenant) {
    throw new Error("Tenant not found")
  }
  if (tenant.tokenEnc) {
    return openTenantCredential(tenant.tokenEnc, { tenantId, field: REGISTRATION_TOKEN_FIELD })
  }
  const minted = await storeNewRegistrationToken(tenantId)
  if (minted) {
    return minted
  }
  const raced = await loadRegistrationTokenEnc(tenantId)
  if (!raced?.tokenEnc) {
    throw new Error("Activation registration token unavailable")
  }
  return openTenantCredential(raced.tokenEnc, { tenantId, field: REGISTRATION_TOKEN_FIELD })
}
