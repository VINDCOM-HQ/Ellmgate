import { getEffectiveLicenseContext, getFeatureAccess, requireLicenseFeature } from "#lib/server/license-features.ts"

export async function isAlertsObservabilityLicensed(tenantId: string): Promise<boolean> {
  const ctx = await getEffectiveLicenseContext(tenantId)
  return getFeatureAccess(ctx, "observabilityAlerts") === "available"
}

export async function requireObservabilityLicense(tenantId: string): Promise<void> {
  await requireLicenseFeature(tenantId, "siemExport")
}

export async function requireSessionObservabilityLicense(tenantId: string): Promise<void> {
  await requireLicenseFeature(tenantId, "sessionObservability")
}

export async function requireExploreObservabilityLicense(tenantId: string): Promise<void> {
  await requireLicenseFeature(tenantId, "observabilityExplore")
}

export async function requireLogsObservabilityLicense(tenantId: string): Promise<void> {
  await requireLicenseFeature(tenantId, "observabilityLogs")
}

export async function requireAlertsObservabilityLicense(tenantId: string): Promise<void> {
  await requireLicenseFeature(tenantId, "observabilityAlerts")
}

export async function isAuditTrailLicensed(tenantId: string): Promise<boolean> {
  const ctx = await getEffectiveLicenseContext(tenantId)
  return getFeatureAccess(ctx, "auditTrail") === "available"
}

export async function requireAuditTrailLicense(tenantId: string): Promise<void> {
  await requireLicenseFeature(tenantId, "auditTrail")
}
