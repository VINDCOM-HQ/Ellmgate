import { ToolApprovalAudit } from "@vindcom/platform-core/schemas/tool-approval-audit"
import { db } from "#db"
import { auditTrailTable } from "#schema"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { answerInternalIngest, readInternalIngest } from "#lib/server/internal-ingest.ts"
import type { RequestHandler } from "./$types"
import { signAuditRow } from "#lib/server/audit-signing.ts"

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
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)
    const ingest = await readInternalIngest(request, ToolApprovalAudit.Event)
    const tenantId = await gatewayDeploymentTenantId()
    return await answerInternalIngest("gateway.toolApprovalAuditEvents", ingest, async (body) => {
      await db()
        .insert(auditTrailTable)
        .values(
          await signAuditRow({
            tenantId,
            actorId: body.userId,
            actorEmail: null,
            action: body.action,
            resource: AUDIT_RESOURCE,
            resourceId: body.approvalId,
            ipAddress: "system",
            details: approvalDetails(body),
          }),
        )
      return { accepted: 1 }
    })
  } catch (e) {
    return handleError(e)
  }
}
