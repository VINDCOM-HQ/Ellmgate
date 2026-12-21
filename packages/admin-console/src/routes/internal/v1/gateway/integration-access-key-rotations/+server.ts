import { GatewayIdentityApi } from "@vindcom/platform-core/internal-api/gateway-identity"
import { withTenantDbTransaction } from "#db"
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

const ROUTE_ID = "gateway.integrationKeyRotations.create"
const KEY_LOCATION_PREFIX = "/api/v1/integration-access-keys/"

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)
    const idempotencyKey = readIdempotencyKey(request)
    const body = await parseBody(request, GatewayIdentityApi.SelfRotateRequest)
    const tenantId = await resolveConfiguredIntegrationTenantId()
    const rotated = await withTenantDbTransaction(tenantId, async () => {
      const result = await rotateIntegrationKeyTokenByCurrentHash({ tenantId, idempotencyKey, ...body })
      if (result.replayed) return result

      await auditLog({ tenantId, userId: result.row.actingUserId, email: "", roles: [], session: null }, request, 201, {
        resource: "integration_access_key",
        resourceId: result.row.id,
        action: "integration_access_key.self_rotate",
        details: {
          relayedBy: "gateway-service",
          change: {
            v: 1,
            fields: ["previousTokenExpiresAt", "rotatedAt", "tokenHash"],
            masked: ["tokenHash"],
          },
        },
      })
      return result
    })
    return internalData(ROUTE_ID, { plaintextToken: rotated.plaintextToken }, rotated.replayed ? 200 : 201, {
      Location: `${KEY_LOCATION_PREFIX}${encodeURIComponent(rotated.row.id)}`,
    })
  } catch (e) {
    return handleError(e)
  }
}
