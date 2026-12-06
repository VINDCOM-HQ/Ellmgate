import { nowMs } from "@vindcom/admin-console-core/clock"
import { eq } from "drizzle-orm"
import { db } from "#db"
import { tenantTable } from "#schema"
import { License } from "@vindcom/platform-core/schemas/license"
import { mapActivationServerStatus } from "#lib/server/license-status-map.ts"
import { syncIdentityProviderWithLicence } from "#lib/server/identity-provider-licence-sync.ts"
import { announceLicenseChange } from "#lib/server/license-change.ts"

async function afterLicenceWrite(tenantId: string): Promise<void> {
  await syncIdentityProviderWithLicence()
  await announceLicenseChange(tenantId)
}

export async function applyActivationServerLicenseState(
  tenantId: string,
  data: {
    tier: License.Tier
    status: License.Status
    features: License.Features
    expiresAt: string | null
    gracePeriodUntil: string | null
  },
): Promise<void> {
  await db()
    .update(tenantTable)
    .set({
      licenseTier: data.tier,
      licenseStatus: mapActivationServerStatus(data.status),
      licenseFeatures: data.features,
      licenseExpiresAt: data.expiresAt ? new Date(data.expiresAt) : null,
      gracePeriodUntil: data.gracePeriodUntil ? new Date(data.gracePeriodUntil) : null,
      lastLicenseCheckAt: new Date(nowMs()),
    })
    .where(eq(tenantTable.id, tenantId))
  await afterLicenceWrite(tenantId)
}

export async function applyActivationServerHeartbeatState(
  tenantId: string,
  data: {
    status: License.Status
    features?: License.Features | null
    gracePeriodUntil: string | null
  },
): Promise<void> {
  await db()
    .update(tenantTable)
    .set({
      licenseStatus: mapActivationServerStatus(data.status),
      lastLicenseCheckAt: new Date(nowMs()),
      gracePeriodUntil: data.gracePeriodUntil ? new Date(data.gracePeriodUntil) : null,
      ...(data.features === undefined ? {} : { licenseFeatures: data.features }),
    })
    .where(eq(tenantTable.id, tenantId))
  await afterLicenceWrite(tenantId)
}

export async function markStoredLicenseSuspended(tenantId: string): Promise<void> {
  await db()
    .update(tenantTable)
    .set({
      licenseStatus: mapActivationServerStatus("suspended"),
      gracePeriodUntil: null,
      lastLicenseCheckAt: new Date(nowMs()),
    })
    .where(eq(tenantTable.id, tenantId))
  await afterLicenceWrite(tenantId)
}

export async function clearStoredLicenseState(tenantId: string): Promise<void> {
  await db()
    .update(tenantTable)
    .set({
      licenseKeyEnc: null,
      licenseTier: License.DEFAULT_TIER,
      licenseMaxSeats: null,
      licenseStatus: "active",
      licenseFeatures: null,
      licenseExpiresAt: null,
      gracePeriodUntil: null,
      licenseActivationContext: null,
      lastLicenseCheckAt: null,
      tenantApiKeyEnc: null,
    })
    .where(eq(tenantTable.id, tenantId))
  await afterLicenceWrite(tenantId)
}
