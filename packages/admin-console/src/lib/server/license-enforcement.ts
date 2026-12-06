import { nowMs } from "@vindcom/admin-console-core/clock"
import { eq } from "drizzle-orm"
import { db } from "#db"
import { tenantTable } from "#schema"
import { License } from "@vindcom/platform-core/schemas/license"
import { licenseRevision, type StoredLicenceState } from "#lib/server/license-revision.ts"

const LICENSED_TIERS = new Set<License.Tier>(["community", "enterprise"])
const LICENSED_STATUSES = new Set(["active", "grace_period"])
const NO_STORED_LICENCE: StoredLicenceState = {
  licenseKeyEnc: null,
  tenantApiKeyEnc: null,
  licenseTier: null,
  licenseStatus: null,
  licenseFeatures: null,
  licenseExpiresAt: null,
  gracePeriodUntil: null,
}

function computeLicensed(tier: License.Tier, status: string): boolean {
  return LICENSED_TIERS.has(tier) && LICENSED_STATUSES.has(status)
}

export interface EffectiveLicense {
  tier: License.Tier
  status: string
  enforced: boolean
  licensed: boolean
  lastCheckAt: Date | null
  expiresAt: Date | null
  gracePeriodUntil: Date | null
}

export type EffectiveLicenseState = {
  readonly license: EffectiveLicense
  readonly revision: string
}

export type LicenseTransaction = Parameters<Parameters<ReturnType<typeof db>["transaction"]>[0]>[0]

type StoredLicenceRow = StoredLicenceState & {
  readonly lastLicenseCheckAt: Date | null
}

async function readStoredLicence(
  tenantId: string,
  transaction?: LicenseTransaction,
): Promise<StoredLicenceRow | undefined> {
  const query = (transaction ?? db())
    .select({
      licenseKeyEnc: tenantTable.licenseKeyEnc,
      tenantApiKeyEnc: tenantTable.tenantApiKeyEnc,
      licenseTier: tenantTable.licenseTier,
      licenseStatus: tenantTable.licenseStatus,
      licenseFeatures: tenantTable.licenseFeatures,
      licenseExpiresAt: tenantTable.licenseExpiresAt,
      gracePeriodUntil: tenantTable.gracePeriodUntil,
      lastLicenseCheckAt: tenantTable.lastLicenseCheckAt,
    })
    .from(tenantTable)
    .where(eq(tenantTable.id, tenantId))
    .limit(1)
  const [tenant] = await (transaction ? query.for("share") : query)
  return tenant
}

function effectiveLicenseOf(tenant: StoredLicenceRow | undefined): EffectiveLicense {
  if (!tenant) {
    return {
      tier: License.DEFAULT_TIER,
      status: "active",
      enforced: false,
      licensed: false,
      lastCheckAt: null,
      expiresAt: null,
      gracePeriodUntil: null,
    }
  }

  if (!tenant.licenseKeyEnc) {
    return {
      tier: License.DEFAULT_TIER,
      status: "active",
      enforced: false,
      licensed: false,
      lastCheckAt: tenant.lastLicenseCheckAt,
      expiresAt: null,
      gracePeriodUntil: null,
    }
  }

  const tier = normalizeStoredTier(tenant.licenseTier)
  const status = tenant.licenseStatus ?? "active"
  return {
    tier,
    status,
    enforced: false,
    licensed: computeLicensed(tier, status),
    lastCheckAt: tenant.lastLicenseCheckAt,
    expiresAt: tenant.licenseExpiresAt,
    gracePeriodUntil: tenant.gracePeriodUntil,
  }
}

export async function getEffectiveLicense(
  tenantId: string,
  transaction?: LicenseTransaction,
): Promise<EffectiveLicense> {
  return effectiveLicenseOf(await readStoredLicence(tenantId, transaction))
}

export async function getEffectiveLicenseState(
  tenantId: string,
  atMs: number = nowMs(),
): Promise<EffectiveLicenseState> {
  const stored = await readStoredLicence(tenantId)
  return {
    license: effectiveLicenseOf(stored),
    revision: licenseRevision(stored ?? NO_STORED_LICENCE, atMs),
  }
}

function normalizeStoredTier(value: string | null | undefined): License.Tier {
  if (value === "community" || value === "enterprise") return value
  return License.DEFAULT_TIER
}

export { countActiveSeats } from "#lib/server/license-seats.ts"
