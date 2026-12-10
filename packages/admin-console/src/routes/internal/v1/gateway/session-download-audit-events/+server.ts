import { SessionDownloadAudit } from "@vindcom/platform-core/schemas/session-download-audit"
import { auditTrailTable } from "#schema"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { readInternalIngest } from "#lib/server/internal-ingest.ts"
import { answerAuditIngest } from "#lib/server/audit-ingest-receipt.ts"
import type { RequestHandler } from "./$types"
import { signAuditRow } from "#lib/server/audit-signing.ts"

const AUDIT_RESOURCE = "gateway_session"

function downloadDetails(body: SessionDownloadAudit.Event) {
  return {
    requestId: body.requestId,
    messages: body.messages,
    format: body.format,
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)
    const ingest = await readInternalIngest(request, SessionDownloadAudit.Event)
    const tenantId = await gatewayDeploymentTenantId()
    return await answerAuditIngest("gateway.sessionDownloadAuditEvents", tenantId, ingest, async (writer, body) => {
      await writer.insert(auditTrailTable).values(
        await signAuditRow({
          tenantId,
          actorId: body.userId,
          actorEmail: null,
          action: body.action,
          resource: AUDIT_RESOURCE,
          resourceId: body.sessionId,
          ipAddress: "system",
          details: downloadDetails(body),
        }),
      )
      return { accepted: 1 }
    })
  } catch (e) {
    return handleError(e)
  }
}
