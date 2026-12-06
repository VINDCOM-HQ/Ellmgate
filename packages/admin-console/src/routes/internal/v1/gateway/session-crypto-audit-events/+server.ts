import { SessionCrypto } from "@vindcom/platform-core/schemas/session-crypto"
import { db } from "#db"
import { auditTrailTable } from "#schema"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { answerInternalIngest, readInternalIngest } from "#lib/server/internal-ingest.ts"
import type { RequestHandler } from "./$types"
import { signAuditRow } from "#lib/server/audit-signing.ts"

const ACTION_PREFIX = "gateway.session_crypto."

function auditAction(action: SessionCrypto.Action): string {
  return `${ACTION_PREFIX}${action}`
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)
    const ingest = await readInternalIngest(request, SessionCrypto.AuditEvent)
    const tenantId = await gatewayDeploymentTenantId()
    return await answerInternalIngest("gateway.sessionCryptoAuditEvents", ingest, async (body) => {
      await db()
        .insert(auditTrailTable)
        .values(
          await signAuditRow({
            tenantId,
            actorId: body.actorUserId,
            actorEmail: body.operatorEmail,
            action: auditAction(body.action),
            resource: "gateway_session_crypto",
            resourceId: body.requestId,
            ipAddress: body.ipAddress,
            details: {
              subjectUserId: body.subjectUserId,
              initiatedBy: body.initiatedBy,
              reason: body.reason,
              sessionsScanned: body.sessionsScanned,
              sessionsAffected: body.sessionsAffected,
              sessionsPurged: body.sessionsPurged,
              messagesUnavailable: body.messagesUnavailable,
              foldersScanned: body.foldersScanned,
              foldersAffected: body.foldersAffected,
              attachmentsUnavailable: body.attachmentsUnavailable,
              sessionIdsSample: body.sessionIdsSample,
              sessionIdsTruncated: body.sessionIdsTruncated,
              userAgent: body.userAgent,
            },
          }),
        )

      return { accepted: 1 }
    })
  } catch (e) {
    return handleError(e)
  }
}
