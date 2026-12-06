import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { requireGatewayRequestLog } from "#lib/server/gateway-request-log-access.ts"
import {
  GATEWAY_OPS_USAGE_PERMISSIONS,
  loadGatewayOpsRequestLogAggregate,
} from "#lib/server/gateway-ops-request-log-aggregate.ts"
import { gatewayOpsSummaryReply } from "#lib/server/gateway-ops-request-log-reply.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireAnyPermission(request, [...GATEWAY_OPS_USAGE_PERMISSIONS])
    await requireGatewayRequestLog(auth.tenantId)
    const aggregate = await loadGatewayOpsRequestLogAggregate({ tenantId: auth.tenantId }, url)
    return Response.json({ data: gatewayOpsSummaryReply(aggregate) }, { headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}
