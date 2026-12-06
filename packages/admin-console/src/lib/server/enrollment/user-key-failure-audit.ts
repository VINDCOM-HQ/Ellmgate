import { db } from "#db"
import { auditTrailTable } from "#schema"
import { logger } from "#lib/server/server-logger.ts"
import { auditRow, systemActor } from "./user-key-audit"
import { signAuditRow } from "#lib/server/audit-signing.ts"

export async function recordUserKeyFailure(input: {
  readonly tenantId: string
  readonly activationId: string | null
  readonly reason: string
  readonly keyThumbprint: string | null
  readonly clientAddress: string
}): Promise<void> {
  try {
    await db()
      .insert(auditTrailTable)
      .values(
        await signAuditRow(
          auditRow({
            tenantId: input.tenantId,
            actor: systemActor(input.clientAddress),
            action: "enrollment_user_key_register_failed",
            resource: "enrollment_activation",
            resourceId: input.activationId,
            details: { reason: input.reason, keyThumbprint: input.keyThumbprint },
          }),
        ),
      )
  } catch (error) {
    logger.error("user key failure audit failed", { error: error instanceof Error ? error.message : String(error) })
  }
}
