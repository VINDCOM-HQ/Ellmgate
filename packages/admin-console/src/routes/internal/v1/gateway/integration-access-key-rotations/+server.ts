import { GatewayIdentityApi } from "@vindcom/platform-core/internal-api/gateway-identity"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { auditLog } from "#lib/server/audit.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import { readIdempotencyKey } from "#lib/server/operational-log-idempotency.ts"
import {
  resolveConfiguredIntegrationTenantId,
  rotateIntegrationKeyTokenByCurrentHash,
} from "#lib/server/integration-access-key.ts"
import type { RequestHandler } from "./$types"

const GATEWAY_SERVICE_ACTOR_ID = "00000000-0000-0000-0000-000000000000"
const ROUTE_ID = "gateway.integrationKeyRotations.create"
const KEY_LOCATION_PREFIX = "/api/v1/integration-access-keys/"

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)
    const idempotencyKey = readIdempotencyKey(request)
    const body = await parseBody(request, GatewayIdentityApi.SelfRotateRequest)
    const tenantId = await resolveConfiguredIntegrationTenantId()
    const rotated = await rotateIntegrationKeyTokenByCurrentHash({ tenantId, idempotencyKey, ...body })
    if (!rotated.replayed) {
      await auditLog(
        { tenantId, userId: GATEWAY_SERVICE_ACTOR_ID, email: "gateway-service", roles: [], session: null },
        request,
        201,
        {
          resource: "integration_access_key",
          resourceId: rotated.row.id,
          action: "integration_access_key.self_rotate",
          details: {
            overlapSeconds: body.overlapSeconds,
            rotatedAt: rotated.row.rotatedAt?.toISOString() ?? null,
            previousTokenExpiresAt: rotated.row.previousTokenExpiresAt?.toISOString() ?? null,
          },
        },
      )
    }
    return internalData(ROUTE_ID, { plaintextToken: rotated.plaintextToken }, rotated.replayed ? 200 : 201, {
      Location: `${KEY_LOCATION_PREFIX}${encodeURIComponent(rotated.row.id)}`,
    })
  } catch (e) {
    return handleError(e)
  }
}
