import { SessionRetentionAudit } from "@vindcom/platform-core/schemas/session-retention-audit"
import { db } from "#db"
import { auditTrailTable } from "#schema"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { SYSTEM_AUDIT_ACTOR_ID } from "#lib/server/audit-constants.ts"
import { answerInternalIngest, readInternalIngest } from "#lib/server/internal-ingest.ts"
import type { RequestHandler } from "./$types"
import { signAuditRow } from "#lib/server/audit-signing.ts"

function perUserCounts(users: readonly SessionRetentionAudit.UserCount[]) {
  return users.map((user) => ({ userId: user.userId, sessionsPurged: user.sessionsPurged }))
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)
    const ingest = await readInternalIngest(request, SessionRetentionAudit.Event)
    const tenantId = await gatewayDeploymentTenantId()
    return await answerInternalIngest("gateway.sessionRetentionAuditEvents", ingest, async (body) => {
      await db()
        .insert(auditTrailTable)
        .values(
          await signAuditRow({
            tenantId,
            actorId: SYSTEM_AUDIT_ACTOR_ID,
            actorEmail: null,
            action: body.action,
            resource: "gateway_session_retention",
            resourceId: body.requestId,
            ipAddress: "system",
            details: {
              initiatedBy: body.initiatedBy,
              cutoff: body.cutoff,
              retentionDays: body.retentionDays,
              sessionsPurged: body.sessionsPurged,
              users: perUserCounts(body.users),
              usersTruncated: body.usersTruncated,
            },
          }),
        )

      return { accepted: 1 }
    })
  } catch (e) {
    return handleError(e)
  }
}
