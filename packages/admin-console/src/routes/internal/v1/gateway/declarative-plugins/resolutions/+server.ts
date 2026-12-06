import { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"
import { and, eq } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { declarativePluginTable } from "#schema"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError, parseBody, apiErrorResponse } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { readTenantField } from "#lib/server/secret-fields.ts"
import { auditLogSecretAccess } from "#lib/server/audit.ts"
import { selectDeclarativePluginsByIdentity } from "#lib/server/declarative-plugin-validation.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import { logger } from "#lib/server/server-logger.ts"
import { PluginManifest } from "@vindcom/platform-core/plugins/declarative/schema"
import type { RequestHandler } from "./$types"

const MAX_PLUGINS = 16

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)

    const tenantId = await gatewayDeploymentTenantId()
    const body = await parseBody(request, GatewayCatalogueApi.DeclarativePluginsResolveRequest)
    if (body.names.length === 0) {
      return internalData("gateway.declarativePlugins.resolve", { plugins: [] })
    }

    const rows = await withTenantDbTransaction(tenantId, (tx) =>
      tx
        .select()
        .from(declarativePluginTable)
        .where(and(eq(declarativePluginTable.tenantId, tenantId), eq(declarativePluginTable.enabled, true))),
    )

    const manifestName = (manifest: unknown): string | undefined => {
      const value = (manifest as { name?: unknown } | null)?.name
      return typeof value === "string" ? value : undefined
    }

    let matched: typeof rows
    try {
      matched = selectDeclarativePluginsByIdentity(rows, body.names)
    } catch (error) {
      return apiErrorResponse({
        status: 409,
        message: error instanceof Error ? error.message : "Declarative plugin identity is ambiguous",
      })
    }

    const plugins: GatewayCatalogueApi.ResolvedDeclarativePlugin[] = []

    const accessedWithSecrets: string[] = []
    for (const row of matched) {
      const manifest = PluginManifest.safeParse(row.manifest)
      if (!manifest.success) {
        logger.warn("declarative plugin manifest no longer parses; skipped", { pluginId: row.id })
        continue
      }
      const secrets = await readTenantField<Record<string, string>>(
        row.secretsEnc,
        tenantId,
        {},
        "declarative_plugin.secrets",
      )
      if (Object.keys(secrets).length > 0) accessedWithSecrets.push(manifestName(row.manifest) ?? row.name)
      plugins.push({
        manifest: manifest.data,
        secrets,
        allowedHosts: row.allowedHosts ?? [],
      })
    }

    await auditLogSecretAccess({
      tenantId,
      request,
      resource: "declarative_plugin_secrets",
      refs: accessedWithSecrets,
    })

    return internalData("gateway.declarativePlugins.resolve", { plugins })
  } catch (e) {
    return handleError(e)
  }
}
