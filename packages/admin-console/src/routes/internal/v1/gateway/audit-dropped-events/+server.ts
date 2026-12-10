import { GatewayAuditDropped } from "@vindcom/platform-core/schemas/gateway-audit-dropped"
import { auditTrailTable } from "#schema"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { SYSTEM_AUDIT_ACTOR_ID } from "#lib/server/audit-constants.ts"
import { readInternalIngest } from "#lib/server/internal-ingest.ts"
import { answerAuditOutcome, recordAuditOnce } from "#lib/server/audit-ingest-receipt.ts"
import { logger } from "#lib/server/server-logger.ts"
import type { RequestHandler } from "./$types"
import { signAuditRow } from "#lib/server/audit-signing.ts"

function droppedDetails(body: GatewayAuditDropped.Event) {
  return {
    dropped: body.dropped,
    firstDroppedAt: body.firstDroppedAt,
    lastDroppedAt: body.lastDroppedAt,
    entries: body.entries.map((entry) => ({
      kind: entry.kind,
      reason: entry.reason,
      dropped: entry.dropped,
      firstDroppedAt: entry.firstDroppedAt,
      lastDroppedAt: entry.lastDroppedAt,
    })),
  }
}

const ROUTE_ID = "gateway.auditDroppedEvents"

function reportDropped(body: GatewayAuditDropped.Event): void {
  logger.error("the gateway dropped audit events before the console recorded them", {
    security: true,
    event: "gateway_audit_dropped",
    dropped: body.dropped,
    entries: body.entries.map((entry) => `${entry.kind}:${entry.reason}`),
  })
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)
    const ingest = await readInternalIngest(request, GatewayAuditDropped.Event)
    const tenantId = await gatewayDeploymentTenantId()
    const outcome = await recordAuditOnce(ROUTE_ID, tenantId, ingest, async (writer, body) => {
      await writer.insert(auditTrailTable).values(
        await signAuditRow({
          tenantId,
          actorId: SYSTEM_AUDIT_ACTOR_ID,
          actorEmail: null,
          action: body.action,
          resource: GatewayAuditDropped.RESOURCE,
          resourceId: body.requestId,
          ipAddress: "system",
          details: droppedDetails(body),
        }),
      )
      return { accepted: 1 }
    })
    if (!outcome.replayed) reportDropped(ingest.body)
    return answerAuditOutcome(ROUTE_ID, outcome)
  } catch (e) {
    return handleError(e)
  }
}
