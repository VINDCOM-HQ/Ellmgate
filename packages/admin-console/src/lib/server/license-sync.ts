import { eq, and, isNotNull } from "drizzle-orm"
import { db } from "#db"
import { tenantTable } from "#schema"
import { openTenantCredential } from "#lib/server/tenant-credential-seal.ts"
import {
  ActivationContractError,
  fetchActivationLicenseStatus,
  resolveActivationServerUrl,
  verifyActivationLicenseKey,
} from "#lib/server/activation-client.ts"
import {
  applyActivationServerLicenseState,
  clearStoredLicenseState,
  markStoredLicenseSuspended,
} from "#lib/server/license-activation-state.ts"
import { resolveStoredLicenseStartupResult } from "#lib/server/license-stored-verification.ts"
import { ActivationHttpError } from "#lib/server/activation-http.ts"
import { getEffectiveLicenseState } from "#lib/server/license-enforcement.ts"
import { logger } from "#lib/server/server-logger.ts"
import type { License } from "@vindcom/platform-core/schemas/license"

type TenantSyncRow = {
  id: string
  name: string
  tenantApiKeyEnc: string | null
  licenseKeyEnc: string | null
}

async function loadTenantForLicenseSync(tenantId: string): Promise<TenantSyncRow | null> {
  const [tenant] = await db()
    .select({
      id: tenantTable.id,
      name: tenantTable.name,
      tenantApiKeyEnc: tenantTable.tenantApiKeyEnc,
      licenseKeyEnc: tenantTable.licenseKeyEnc,
    })
    .from(tenantTable)
    .where(eq(tenantTable.id, tenantId))
    .limit(1)

  return tenant ?? null
}

async function openOptionalCredential(
  ciphertext: string | null,
  tenantId: string,
  field: "tenant_api_key" | "license_key",
): Promise<string | null> {
  if (!ciphertext) {
    return null
  }
  return openTenantCredential(ciphertext, { tenantId, field })
}

async function resolveTenantApiKey(tenant: TenantSyncRow): Promise<string | null> {
  return openOptionalCredential(tenant.tenantApiKeyEnc, tenant.id, "tenant_api_key")
}

async function resolveStoredLicenseKey(tenant: TenantSyncRow): Promise<string | null> {
  return openOptionalCredential(tenant.licenseKeyEnc, tenant.id, "license_key")
}

export async function resolveTenantActivationAccess(
  tenantId: string,
): Promise<{ activationServerUrl: string; tenantApiKey: string } | null> {
  const activationServerUrl = resolveActivationServerUrl()
  if (!activationServerUrl) {
    return null
  }
  const tenant = await loadTenantForLicenseSync(tenantId)
  if (!tenant) {
    return null
  }
  const tenantApiKey = await resolveTenantApiKey(tenant)
  if (!tenantApiKey) {
    return null
  }
  return { activationServerUrl, tenantApiKey }
}

async function applyLicenceStatus(
  tenantId: string,
  access: { activationServerUrl: string; tenantApiKey: string },
): Promise<License.StatusResponse> {
  const status = await fetchActivationLicenseStatus(access)
  await applyActivationServerLicenseState(tenantId, {
    tier: status.tier,
    status: status.status,
    features: status.features,
    expiresAt: status.expiresAt,
    gracePeriodUntil: status.gracePeriodUntil,
  })
  return status
}

type ActivationLicenceStatus =
  | { readonly kind: "status"; readonly status: License.StatusResponse }
  | { readonly kind: "no_active_licence" }

async function readActivationLicenceStatus(access: {
  activationServerUrl: string
  tenantApiKey: string
}): Promise<ActivationLicenceStatus> {
  try {
    return { kind: "status", status: await fetchActivationLicenseStatus(access) }
  } catch (error) {
    if (error instanceof ActivationHttpError && error.upstreamCode === "no_active_license") {
      return { kind: "no_active_licence" }
    }
    throw error
  }
}

async function storeActivationLicenceStatus(tenantId: string, read: ActivationLicenceStatus): Promise<void> {
  if (read.kind === "no_active_licence") {
    await markStoredLicenseSuspended(tenantId)
    logger.warn("licence suspended: the activation service has no active licence for this deployment", { tenantId })
    return
  }
  await applyActivationServerLicenseState(tenantId, {
    tier: read.status.tier,
    status: read.status.status,
    features: read.status.features,
    expiresAt: read.status.expiresAt,
    gracePeriodUntil: read.status.gracePeriodUntil,
  })
  logger.info("licence status re-read after the activation service refused an entitlement token", {
    tenantId,
    tier: read.status.tier,
    status: read.status.status,
  })
}

export async function syncStoredLicenceStatus(tenantId: string, revision: string): Promise<boolean> {
  try {
    const access = await resolveTenantActivationAccess(tenantId)
    if (!access) return false
    const read = await readActivationLicenceStatus(access)
    if ((await getEffectiveLicenseState(tenantId)).revision !== revision) {
      logger.info("licence status re-read skipped: the stored licence changed meanwhile", { tenantId })
      return false
    }
    await storeActivationLicenceStatus(tenantId, read)
    return true
  } catch (error) {
    logger.warn("licence status could not be re-read from the activation service", { tenantId, error })
    return false
  }
}

type StoredLicenceCredentials = {
  activationServerUrl: string
  tenantApiKey: string
  licenseKey: string
}

async function applyVerifiedLicenceStatus(tenantId: string, credentials: StoredLicenceCredentials): Promise<void> {
  const status = await applyLicenceStatus(tenantId, {
    activationServerUrl: credentials.activationServerUrl,
    tenantApiKey: credentials.tenantApiKey,
  })
  logger.info("startup license verification succeeded", { tenantId, tier: status.tier, status: status.status })
}

async function reconcileStoredLicence(tenantId: string, credentials: StoredLicenceCredentials): Promise<boolean> {
  const verification = await verifyActivationLicenseKey(credentials)
  const result = resolveStoredLicenseStartupResult({ verification })
  if (result.outcome === "cleared") {
    logger.warn("startup license verification failed — clearing stored license", { tenantId, reason: result.reason })
    await clearStoredLicenseState(tenantId)
    return false
  }
  if (result.outcome === "suspended") {
    logger.warn("startup license verification failed — licence suspended, credentials kept", {
      tenantId,
      reason: result.reason,
    })
    await markStoredLicenseSuspended(tenantId)
    return false
  }
  await applyVerifiedLicenceStatus(tenantId, credentials)
  return true
}

async function reconcileFailClosed(tenantId: string, credentials: StoredLicenceCredentials): Promise<boolean> {
  try {
    return await reconcileStoredLicence(tenantId, credentials)
  } catch (error) {
    if (!(error instanceof ActivationContractError)) throw error
    logger.error("startup license verification rejected an unexpected activation server response", {
      tenantId,
      endpoint: error.endpoint,
    })
    return false
  }
}

export async function verifyStoredTenantLicenseOnStartup(tenantId: string): Promise<boolean> {
  const activationServerUrl = resolveActivationServerUrl()
  if (!activationServerUrl) {
    return false
  }

  const tenant = await loadTenantForLicenseSync(tenantId)
  if (!tenant) {
    return false
  }

  if (!tenant.licenseKeyEnc) {
    logger.info("startup license verification skipped — no encrypted license key stored", { tenantId })
    return false
  }

  const licenseKey = await resolveStoredLicenseKey(tenant)
  if (!licenseKey) {
    logger.error("startup license verification failed — could not decrypt stored license key", { tenantId })
    await clearStoredLicenseState(tenantId)
    return false
  }

  const tenantApiKey = await resolveTenantApiKey(tenant)
  if (!tenantApiKey) {
    throw new Error("Tenant activation API key unavailable")
  }

  return reconcileFailClosed(tenantId, { activationServerUrl, tenantApiKey, licenseKey })
}

export async function syncAllStoredLicensesOnStartup(): Promise<void> {
  if (!resolveActivationServerUrl()) return

  const tenants = await db()
    .select({ id: tenantTable.id })
    .from(tenantTable)
    .where(and(eq(tenantTable.enabled, true), isNotNull(tenantTable.licenseKeyEnc)))

  for (const tenant of tenants) {
    try {
      await verifyStoredTenantLicenseOnStartup(tenant.id)
    } catch (error) {
      logger.warn("startup license verification failed", {
        tenantId: tenant.id,
        error: error,
      })
    }
  }
}
