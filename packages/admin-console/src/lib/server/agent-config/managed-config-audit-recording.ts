import { AuditRecording } from "@vindcom/platform-core/schemas/audit-recording"
import type { AuditDestinationsModule } from "@vindcom/platform-core/enterprise-contracts/audit-trail"
import { loadAuditTrail } from "#lib/server/enterprise/loaders/audit-trail.ts"
import { isEnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"
import { License } from "@vindcom/platform-core/schemas/license"
import type { EffectiveLicenseContext } from "#lib/server/license-features.ts"
import { deviceAuditGroupId, type DeviceGroupEnrollment } from "./device-audit-group"

export type ResolvedAuditRecording = {
  readonly managed: AuditRecording.Managed
  readonly etagPart: string
}

export type AuditDestinationsLoader = () => Promise<AuditDestinationsModule>

export type AuditRecordingLicence = Pick<EffectiveLicenseContext, "features">

const loadDestinations: AuditDestinationsLoader = async () => (await loadAuditTrail()).destinations

async function destinationsModule(load: AuditDestinationsLoader): Promise<AuditDestinationsModule | null> {
  try {
    return await load()
  } catch (error) {
    if (isEnterpriseEditionRequired(error)) return null
    throw error
  }
}

export function auditRecordingEtagPart(managed: AuditRecording.Managed, policyPart = ""): string {
  return [managed.detail, managed.destination ?? "none", policyPart].join(":")
}

export async function resolveAuditRecording(
  tenantId: string,
  licenseCtx: AuditRecordingLicence,
  groupId: string | null,
  load: AuditDestinationsLoader = loadDestinations,
): Promise<ResolvedAuditRecording> {
  const detail = AuditRecording.detailFor(License.hasFeature(licenseCtx.features, "auditTrail"))
  const communityOnly = { managed: { detail }, etagPart: auditRecordingEtagPart({ detail }) }
  if (!License.hasFeature(licenseCtx.features, "auditExport")) return communityOnly
  const destinations = await destinationsModule(load)
  if (!destinations) return communityOnly
  const [destination, policyPart] = await Promise.all([
    destinations.resolve(tenantId, groupId),
    destinations.etagPart(tenantId),
  ])
  const managed = { detail, destination }
  return { managed, etagPart: auditRecordingEtagPart(managed, policyPart) }
}

export async function resolveDeviceAuditRecording(
  tenantId: string,
  licenseCtx: AuditRecordingLicence,
  enrollment: DeviceGroupEnrollment | undefined,
): Promise<ResolvedAuditRecording> {
  const needsGroup = License.hasFeature(licenseCtx.features, "auditExport")
  const groupId = needsGroup ? await deviceAuditGroupId(tenantId, enrollment) : null
  return resolveAuditRecording(tenantId, licenseCtx, groupId)
}
