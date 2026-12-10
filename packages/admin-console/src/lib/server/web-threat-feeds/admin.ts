import { requireRole, type AuthContext } from "#lib/server/auth.ts"
import { areaRequirement } from "#lib/access-permissions.ts"
import { recordAuditEntryChange } from "#lib/server/console-change.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import type { ConsoleAuditSink } from "@vindcom/platform-core/enterprise-contracts/console-host"

export async function requireThreatFeedAdmin(request: Request): Promise<AuthContext> {
  const auth = await requireRole(request, areaRequirement("security", request.method))
  await requireLicenseFeature(auth.tenantId, "webThreatFeeds")
  return auth
}

export function threatFeedAudit(auth: AuthContext, request: Request): ConsoleAuditSink {
  return (status, details) => recordAuditEntryChange(auth, request, status, { details })
}
