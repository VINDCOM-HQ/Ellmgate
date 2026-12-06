import { and, eq } from "drizzle-orm"
import {
  SYSTEM_AUDIT_ACTOR_ID,
  SystemAuditSubject,
  systemAuditDetails,
} from "@vindcom/admin-console-core/system-audit-actor"
import { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"
import { db } from "#db"
import { auditTrailTable, mcpOauthClientTable, mcpServerTable } from "#schema"
import { ApiError, handleError } from "#lib/server/api-utils.ts"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { openMcpOauthClientSecret } from "#lib/server/mcp-oauth-client.ts"
import { internalData, internalQuery } from "#lib/server/internal-reply.ts"
import { env } from "#runtime-env"
import type { RequestHandler } from "./$types"
import { signAuditRow } from "#lib/server/audit-signing.ts"

const ROUTE_ID = "gateway.mcpOauthClients.list"
const PER_USER_OAUTH = "per_user_oauth"
const REGISTRATION_MODE_CIMD = "cimd"
const TOKEN_ENDPOINT_AUTH_METHOD_NONE = "none"

function requiresClientSecret(registrationMode: string, tokenEndpointAuthMethod: string): boolean {
  return registrationMode !== REGISTRATION_MODE_CIMD && tokenEndpointAuthMethod !== TOKEN_ENDPOINT_AUTH_METHOD_NONE
}

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    requireGatewayService(request)
    const { serverName } = internalQuery(ROUTE_ID, GatewayCatalogueApi.McpOauthClientsQuery, url)

    const tenantId = await gatewayDeploymentTenantId()

    const [server] = await db()
      .select({
        id: mcpServerTable.id,
        url: mcpServerTable.url,
        oauthClientId: mcpServerTable.oauthClientId,
      })
      .from(mcpServerTable)
      .where(
        and(
          eq(mcpServerTable.tenantId, tenantId),
          eq(mcpServerTable.name, serverName),
          eq(mcpServerTable.enabled, true),
          eq(mcpServerTable.credentialMode, PER_USER_OAUTH),
        ),
      )
      .limit(1)

    if (!server?.oauthClientId || !server.url) {
      return internalData(ROUTE_ID, [])
    }

    const [client] = await db()
      .select({
        id: mcpOauthClientTable.id,
        label: mcpOauthClientTable.label,
        issuer: mcpOauthClientTable.issuer,
        registrationMode: mcpOauthClientTable.registrationMode,
        clientId: mcpOauthClientTable.clientId,
        clientSecretEnc: mcpOauthClientTable.clientSecretEnc,
        tokenEndpointAuthMethod: mcpOauthClientTable.tokenEndpointAuthMethod,
        cimdDocumentUrl: mcpOauthClientTable.cimdDocumentUrl,
        redirectUri: mcpOauthClientTable.redirectUri,
        defaultScopes: mcpOauthClientTable.defaultScopes,
        supportsRefreshToken: mcpOauthClientTable.supportsRefreshToken,
        enabled: mcpOauthClientTable.enabled,
      })
      .from(mcpOauthClientTable)
      .where(and(eq(mcpOauthClientTable.tenantId, tenantId), eq(mcpOauthClientTable.id, server.oauthClientId)))
      .limit(1)

    if (!client) {
      return internalData(ROUTE_ID, [])
    }

    const base = {
      id: client.id,
      label: client.label,
      issuer: client.issuer,
      registrationMode: client.registrationMode,
      clientId: client.clientId,
      tokenEndpointAuthMethod: client.tokenEndpointAuthMethod,
      cimdDocumentUrl: client.cimdDocumentUrl,
      redirectUri: client.redirectUri,
      defaultScopes: Array.isArray(client.defaultScopes) ? [...client.defaultScopes] : [],
      supportsRefreshToken: client.supportsRefreshToken,
      enabled: client.enabled,
      serverUrl: server.url,
      mcpServerId: server.id,
      gatewayUrl: env().GATEWAY_URL,
    }

    if (!requiresClientSecret(client.registrationMode, client.tokenEndpointAuthMethod)) {
      return internalData(ROUTE_ID, [base])
    }

    const clientSecret = await openMcpOauthClientSecret(client.clientSecretEnc, tenantId)
    if (!clientSecret) {
      throw new ApiError(422, "The linked OAuth client has no usable client secret", "mcp_oauth_client_incomplete")
    }

    await db()
      .insert(auditTrailTable)
      .values(
        await signAuditRow({
          tenantId,
          actorId: SYSTEM_AUDIT_ACTOR_ID,
          action: "gateway.mcp_oauth_client.secret.access",
          resource: "mcp_oauth_client",
          resourceId: client.id,
          details: systemAuditDetails(SystemAuditSubject.GATEWAY, { mcpServerId: server.id }),
        }),
      )

    return internalData(ROUTE_ID, [{ ...base, clientSecret }])
  } catch (e) {
    return handleError(e)
  }
}
