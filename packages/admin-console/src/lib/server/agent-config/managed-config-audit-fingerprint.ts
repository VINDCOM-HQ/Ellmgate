import { AuditFingerprint } from "@vindcom/platform-core/security/audit-fingerprint"
import { agentAuditFingerprintKey } from "#lib/server/audit-fingerprint-keys.ts"
import { logger } from "#lib/server/server-logger.ts"

export async function loadAgentAuditFingerprint(tenantId: string): Promise<AuditFingerprint.WireKey | undefined> {
  try {
    return AuditFingerprint.keyToWire(await agentAuditFingerprintKey(tenantId))
  } catch (error) {
    logger.warn("the audit fingerprint key could not be loaded; agents record decisions without a fingerprint", {
      errorName: error instanceof Error ? error.name : "unknown",
    })
    return undefined
  }
}
