import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { managedSkillTable } from "#schema"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)

    const tenantId = await gatewayDeploymentTenantId()

    const skills = await db()
      .select({
        name: managedSkillTable.name,
        description: managedSkillTable.description,
        disabled: managedSkillTable.disabled,
      })
      .from(managedSkillTable)
      .where(and(eq(managedSkillTable.tenantId, tenantId), eq(managedSkillTable.disabled, false)))

    return internalData("gateway.skills.list", skills)
  } catch (e) {
    return handleError(e)
  }
}
