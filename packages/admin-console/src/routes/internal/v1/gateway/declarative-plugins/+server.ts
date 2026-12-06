import { and, eq } from "drizzle-orm"
import { parseManifest, toolWireName } from "@vindcom/platform-core/plugins/declarative/index"
import { withTenantDbTransaction } from "#db"
import { declarativePluginTable } from "#schema"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)

    const tenantId = await gatewayDeploymentTenantId()

    const plugins = await withTenantDbTransaction(tenantId, (tx) =>
      tx
        .select({
          id: declarativePluginTable.id,
          name: declarativePluginTable.name,
          description: declarativePluginTable.description,
          enabled: declarativePluginTable.enabled,
          manifest: declarativePluginTable.manifest,
        })
        .from(declarativePluginTable)
        .where(and(eq(declarativePluginTable.tenantId, tenantId), eq(declarativePluginTable.enabled, true))),
    )

    const data = plugins.map((plugin) => {
      const parsed = parseManifest(plugin.manifest)
      const manifest = parsed.ok ? parsed.manifest : undefined
      const tools = manifest
        ? manifest.tools.map((tool) => ({
            name: toolWireName(manifest.name, tool.name),
            description: tool.description,
          }))
        : []
      return {
        id: plugin.id,
        name: plugin.name,
        description: plugin.description,
        enabled: plugin.enabled,
        tools,
      }
    })

    return internalData("gateway.declarativePlugins.list", data)
  } catch (e) {
    return handleError(e)
  }
}
