import type { AuditGapQueryOptions, AuditGapSummary } from "@vindcom/platform-core/enterprise-contracts/audit-trail"
import { loadAuditTrail } from "#lib/server/enterprise/loaders/audit-trail.ts"

export type { AuditGapQueryOptions, AuditGapSummary } from "@vindcom/platform-core/enterprise-contracts/audit-trail"

export async function queryAuditGapSummary(
  tenantId: string,
  options: AuditGapQueryOptions = {},
): Promise<AuditGapSummary> {
  const auditTrail = await loadAuditTrail()
  return auditTrail.gapSummary(tenantId, options)
}
