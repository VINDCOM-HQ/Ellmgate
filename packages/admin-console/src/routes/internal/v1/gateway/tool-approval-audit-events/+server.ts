import { ToolApprovalAudit } from "@vindcom/platform-core/schemas/tool-approval-audit"
import { auditTrailTable } from "#schema"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { readInternalIngest } from "#lib/server/internal-ingest.ts"
import { answerAuditIngest } from "#lib/server/audit-ingest-receipt.ts"
import type { RequestHandler } from "./$types"
import { signAuditRow } from "#lib/server/audit-signing.ts"
import { recordsFullAuditDetail } from "#lib/server/audit-detail-edition.ts"
import { reduceToolApprovalDetails } from "@vindcom/enterprise-core/audit/edition-detail"

const AUDIT_RESOURCE = "gateway_tool_approval"

function approvalDetails(body: ToolApprovalAudit.Event) {
  return {
    requestId: body.requestId,
    sessionId: body.sessionId,
    toolName: body.toolName,
    serverName: body.serverName,
    authMethod: body.authMethod,
    integrationKeyId: body.integrationKeyId,
    occurredAt: body.occurredAt,
    ...(body.refusalClass === undefined ? {} : { refusalClass: body.refusalClass }),
    ...(body.blocks === undefined ? {} : { blocks: body.blocks }),
    ...(body.blockLimit === undefined ? {} : { blockLimit: body.blockLimit }),
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)
    const ingest = await readInternalIngest(request, ToolApprovalAudit.Event)
    const tenantId = await gatewayDeploymentTenantId()
    return await answerAuditIngest("gateway.toolApprovalAuditEvents", tenantId, ingest, async (writer, body) => {
      await writer.insert(auditTrailTable).values(
        await signAuditRow({
          tenantId,
          actorId: body.userId,
          actorEmail: null,
          action: body.action,
          resource: AUDIT_RESOURCE,
          resourceId: body.approvalId,
          ipAddress: "system",
          details: reduceToolApprovalDetails(approvalDetails(body), await recordsFullAuditDetail(tenantId)),
        }),
      )
      return { accepted: 1 }
    })
  } catch (e) {
    return handleError(e)
  }
}
