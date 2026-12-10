import { getEffectiveLicenseContext, hasLicenseFeature } from "#lib/server/license-features.ts"

export async function recordsFullAuditDetail(tenantId: string): Promise<boolean> {
  return hasLicenseFeature(await getEffectiveLicenseContext(tenantId), "auditTrail")
}
