import type {
  AuditDestinationsChange,
  AuditDestinationsView,
  DeviceReportingOptions,
  DeviceReportingReport,
} from "@vindcom/platform-core/enterprise-contracts/audit-trail"
import type { AuditRecording } from "@vindcom/platform-core/schemas/audit-recording"
import { loadAuditTrail } from "#lib/server/enterprise/loaders/audit-trail.ts"

export async function readAuditDestinations(tenantId: string): Promise<AuditDestinationsView> {
  return (await loadAuditTrail()).destinations.read(tenantId)
}

export async function replaceAuditDestinations(
  tenantId: string,
  policy: AuditRecording.DestinationPolicy,
  actorId: string | null,
): Promise<AuditDestinationsChange> {
  return (await loadAuditTrail()).destinations.replace(tenantId, policy, actorId)
}

export async function queryDeviceReporting(
  tenantId: string,
  options: DeviceReportingOptions = {},
): Promise<DeviceReportingReport> {
  return (await loadAuditTrail()).deviceReporting(tenantId, options)
}
