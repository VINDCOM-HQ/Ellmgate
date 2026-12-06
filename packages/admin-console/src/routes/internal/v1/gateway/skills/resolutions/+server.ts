import { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"
import { and, eq, inArray } from "drizzle-orm"
import { db } from "#db"
import { managedSkillTable } from "#schema"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import type { RequestHandler } from "./$types"

const MAX_TOTAL_BYTES = 16 * 1024

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)

    const tenantId = await gatewayDeploymentTenantId()

    const body = await parseBody(request, GatewayCatalogueApi.SkillsResolveRequest)
    if (body.names.length === 0) {
      return internalData("gateway.skills.resolve", { skills: [], totalBytes: 0 })
    }

    const uniqueNames = Array.from(new Set(body.names))

    const rows = await db()
      .select({
        name: managedSkillTable.name,
        content: managedSkillTable.content,
      })
      .from(managedSkillTable)
      .where(
        and(
          eq(managedSkillTable.tenantId, tenantId),
          eq(managedSkillTable.disabled, false),
          inArray(managedSkillTable.name, uniqueNames),
        ),
      )

    const byName = new Map(rows.map((r) => [r.name, r.content]))
    const ordered: Array<{ name: string; content: string }> = []
    let total = 0
    for (const name of uniqueNames) {
      const content = byName.get(name)
      if (typeof content !== "string") continue
      const bytes = Buffer.byteLength(content, "utf8")
      if (total + bytes > MAX_TOTAL_BYTES) {
        break
      }
      total += bytes
      ordered.push({ name, content })
    }

    return internalData("gateway.skills.resolve", { skills: ordered, totalBytes: total })
  } catch (e) {
    return handleError(e)
  }
}
