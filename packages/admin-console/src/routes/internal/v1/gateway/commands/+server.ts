import { eq } from "drizzle-orm"
import { db } from "#db"
import { managedCommandTable } from "#schema"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)

    const tenantId = await gatewayDeploymentTenantId()

    const commands = await db()
      .select({
        id: managedCommandTable.id,
        name: managedCommandTable.name,
        template: managedCommandTable.template,
        description: managedCommandTable.description,
        agent: managedCommandTable.agent,
        model: managedCommandTable.model,
      })
      .from(managedCommandTable)
      .where(eq(managedCommandTable.tenantId, tenantId))

    return internalData("gateway.commands.list", commands)
  } catch (e) {
    return handleError(e)
  }
}
