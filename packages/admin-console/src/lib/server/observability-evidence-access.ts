import type { AuthContext } from "#lib/server/auth.ts"
import { getMergedPermissions } from "#lib/server/department-auth.ts"
import { isAuditTrailLicensed } from "#lib/server/observability-license.ts"
import {
  decideObservabilityEvidenceAccess,
  type ObservabilityEvidenceAccess,
} from "#lib/server/observability-access.ts"

export async function resolveObservabilityEvidenceAccess(auth: AuthContext): Promise<ObservabilityEvidenceAccess> {
  const perms = await getMergedPermissions(auth)
  const wantsFullAudit = perms.flags.view_audit_trail === true
  const licensed = wantsFullAudit ? await isAuditTrailLicensed(auth.tenantId) : false
  return decideObservabilityEvidenceAccess(perms, licensed)
}
