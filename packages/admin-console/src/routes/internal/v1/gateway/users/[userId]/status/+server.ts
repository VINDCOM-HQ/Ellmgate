import { eq } from "drizzle-orm"
import { db } from "#db"
import { tenantTable } from "#schema"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError, ApiError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { resolveGatewayUserId } from "#lib/server/gateway-user.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import { isSuspended } from "#lib/server/account-suspension.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    requireGatewayService(request)

    const tenantId = await gatewayDeploymentTenantId()

    const [tenant] = await db()
      .select({ enabled: tenantTable.enabled })
      .from(tenantTable)
      .where(eq(tenantTable.id, tenantId))
      .limit(1)

    let userEnabled = false
    let suspended = false
    try {
      const user = await resolveGatewayUserId(tenantId, params.userId)
      userEnabled = user.enabled
      suspended = isSuspended(user)
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        userEnabled = false
      } else {
        throw e
      }
    }

    return internalData("gateway.users.status", {
      enabled: userEnabled,
      tenantEnabled: Boolean(tenant?.enabled),
      suspended,
    })
  } catch (e) {
    return handleError(e)
  }
}
