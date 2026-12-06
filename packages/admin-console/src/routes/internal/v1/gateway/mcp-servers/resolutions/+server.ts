import { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"
import { and, eq, inArray } from "drizzle-orm"
import { IntegrationAccessKey } from "@vindcom/platform-core/schemas/integration-access-key"
import { db } from "#db"
import { mcpServerTable } from "#schema"
import type { McpCredentialMode } from "#schema"
import { normalizeMcpHeaders } from "#lib/mcp-headers.ts"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { readTenantField } from "#lib/server/secret-fields.ts"
import { resolveTenantCredentialHeader } from "#lib/server/mcp-tenant-credential-read.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import { resolvedMcpCallSettings } from "#lib/server/mcp-call-settings.ts"
import type { RequestHandler } from "./$types"

const NO_STORE = { "Cache-Control": "no-store" }

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)

    const tenantId = await gatewayDeploymentTenantId()
    const body = await parseBody(request, GatewayCatalogueApi.McpServersResolveRequest)
    if (body.names.length === 0) {
      return internalData("gateway.mcpServers.resolve", { servers: [] })
    }

    const uniqueNames = Array.from(new Set(body.names))

    const rows = await db()
      .select({
        id: mcpServerTable.id,
        name: mcpServerTable.name,
        slug: mcpServerTable.slug,
        type: mcpServerTable.type,
        url: mcpServerTable.url,
        command: mcpServerTable.command,
        args: mcpServerTable.args,
        env: mcpServerTable.env,
        headersEnc: mcpServerTable.headersEnc,
        credentialMode: mcpServerTable.credentialMode,
        tenantCredentialEnc: mcpServerTable.tenantCredentialEnc,
        tenantCredentialHeader: mcpServerTable.tenantCredentialHeader,
        tenantCredentialScheme: mcpServerTable.tenantCredentialScheme,
        connectTimeoutMs: mcpServerTable.connectTimeoutMs,
        toolCallTimeoutMs: mcpServerTable.toolCallTimeoutMs,
        annotationTrust: mcpServerTable.annotationTrust,
        capturePayloads: mcpServerTable.capturePayloads,
      })
      .from(mcpServerTable)
      .where(
        and(
          eq(mcpServerTable.tenantId, tenantId),
          eq(mcpServerTable.enabled, true),
          inArray(mcpServerTable.name, uniqueNames),
        ),
      )

    const byName = new Map(rows.map((r) => [r.name, r]))
    const servers: Array<
      {
        name: string
        type: "local" | "remote" | "sse"
        url?: string
        slug: string
        mcpServerId: string
        credentialMode: McpCredentialMode
        command: string[]
        args: string[]
        env: Record<string, string>
        headers: Record<string, string>
      } & ReturnType<typeof resolvedMcpCallSettings>
    > = []

    for (const name of uniqueNames) {
      const row = byName.get(name)
      if (!row) continue
      const type = row.type as "local" | "remote" | "sse"
      const headersPlain = await readTenantField<Record<string, string>>(
        row.headersEnc,
        tenantId,
        {},
        "mcp_server.headers",
      )
      const credentialHeader = await resolveTenantCredentialHeader(row, tenantId)
      const headers = normalizeMcpHeaders({ ...headersPlain, ...credentialHeader })
      servers.push({
        name: row.name,
        type,
        ...(row.url ? { url: row.url } : {}),
        slug: row.slug,
        mcpServerId: row.id,
        credentialMode: row.credentialMode,
        command: Array.isArray(row.command) ? (row.command as string[]) : [],
        args: Array.isArray(row.args) ? (row.args as string[]) : [],
        env: (row.env ?? {}) as Record<string, string>,
        headers,
        ...resolvedMcpCallSettings(row),
      })
    }

    return internalData("gateway.mcpServers.resolve", { servers })
  } catch (e) {
    return handleError(e)
  }
}
