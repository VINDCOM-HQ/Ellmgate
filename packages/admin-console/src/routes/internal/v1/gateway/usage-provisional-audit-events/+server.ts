import { UsageProvisionalAudit } from "@vindcom/platform-core/schemas/usage-provisional-audit"
import { db } from "#db"
import { auditTrailTable } from "#schema"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { SYSTEM_AUDIT_ACTOR_ID } from "#lib/server/audit-constants.ts"
import { answerInternalIngest, readInternalIngest } from "#lib/server/internal-ingest.ts"
import type { RequestHandler } from "./$types"
import { signAuditRow } from "#lib/server/audit-signing.ts"

const AUDIT_RESOURCE = "gateway_usage_provisional"

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)
    const ingest = await readInternalIngest(request, UsageProvisionalAudit.Event)
    const tenantId = await gatewayDeploymentTenantId()

    return await answerInternalIngest("gateway.usageProvisionalAuditEvents", ingest, async (body) => {
      await db()
        .insert(auditTrailTable)
        .values(
          await signAuditRow({
            tenantId,
            actorId: SYSTEM_AUDIT_ACTOR_ID,
            actorEmail: null,
            action: body.action,
            resource: AUDIT_RESOURCE,
            resourceId: body.entryId,
            ipAddress: "system",
            details: {
              initiatedBy: body.initiatedBy,
              userId: body.userId,
              attempts: body.attempts,
              entryState: body.entryState,
              createdAt: body.createdAt,
            },
          }),
        )
      return { accepted: 1 }
    })
  } catch (e) {
    return handleError(e)
  }
}
