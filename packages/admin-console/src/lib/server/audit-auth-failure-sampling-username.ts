import { resolveDeploymentTenantId } from "#lib/server/audit.ts"
import { usernameAuditFingerprint } from "#lib/server/audit-fingerprint-keys.ts"
import { logger } from "#lib/server/server-logger.ts"
import { recordsFullAuditDetail } from "#lib/server/audit-detail-edition.ts"

export async function attemptedUsernameHash(username: string): Promise<string | undefined> {
  try {
    const tenantId = await resolveDeploymentTenantId()
    if (!tenantId) return undefined
    if (!(await recordsFullAuditDetail(tenantId))) return undefined
    return await usernameAuditFingerprint(tenantId, username)
  } catch (error) {
    logger.warn("the attempted username could not be fingerprinted; the failure is recorded without it", {
      errorName: error instanceof Error ? error.name : "unknown",
    })
    return undefined
  }
}
