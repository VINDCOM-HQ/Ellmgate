import { and, eq } from "drizzle-orm"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"
import { db } from "#db"
import { agentPersonaTable } from "#schema"
import { ApiError, handleError } from "#lib/server/api-utils.ts"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { parseGroupsHeader } from "#lib/server/gateway-roles.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { isUuidString } from "#lib/server/idp-directory.ts"
import { resolveMcpAccess } from "#lib/server/mcp-access.ts"
import type { McpAccessDecision, McpAccessSubject } from "#lib/server/mcp-access.ts"
import { internalData, internalQuery } from "#lib/server/internal-reply.ts"
import type { RequestHandler } from "./$types"

const ROUTE_ID = "gateway.mcpAccess"

function userSubjectHeader(request: Request): string {
  const raw = request.headers.get("x-user-subject")
  if (raw === null || !isUuidString(raw)) throw validationError("x-user-subject", "Must be a UUID")
  return raw
}

async function resolvePersonaId(name: string | undefined, tenantId: string): Promise<string | undefined> {
  if (name === undefined) return undefined
  const [persona] = await db()
    .select({ id: agentPersonaTable.id })
    .from(agentPersonaTable)
    .where(and(eq(agentPersonaTable.tenantId, tenantId), eq(agentPersonaTable.name, name)))
    .limit(1)

  if (!persona) throw new ApiError(404, "persona not found")
  return persona.id
}

async function resolveSubject(
  request: Request,
  query: GatewayCatalogueApi.McpAccessQuery,
  tenantId: string,
): Promise<McpAccessSubject> {
  const agentPersonaId = await resolvePersonaId(query.personaName, tenantId)
  const integrationAccessKeyId = query.integrationAccessKeyId

  if (integrationAccessKeyId) {
    return {
      tenantId,
      kind: "integration_access_key",
      integrationAccessKeyId,
      ...(agentPersonaId ? { agentPersonaId } : {}),
    }
  }

  const userId = userSubjectHeader(request)

  return {
    tenantId,
    kind: "user",
    userId,
    idpGroups: parseGroupsHeader(request.headers.get("x-user-groups")),
    ...(agentPersonaId ? { agentPersonaId } : {}),
  }
}

function toGatewayWire(decision: McpAccessDecision) {
  return {
    policyVersion: decision.policyVersion,
    policySource: decision.policySource,
    principalStatus: decision.principalStatus,
    servers: decision.servers.map((server) => ({
      mcpServerId: server.mcpServerId,
      slug: server.slug,
      name: server.name,
      credentialMode: server.credentialMode,
      allowedTools: [...server.allowedTools],
      definitionHashes: { ...server.definitionHashes },
      unavailableReason: server.unavailableReason,
    })),
    allowedTools: decision.allowedTools.map((entry) => ({
      mcpServerId: entry.mcpServerId,
      wireName: entry.wireName,
      toolName: entry.toolName,
      definitionHash: entry.definitionHash,
      severity: entry.severity,
    })),
  }
}

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    requireGatewayService(request)
    const query = internalQuery(ROUTE_ID, GatewayCatalogueApi.McpAccessQuery, url)

    const tenantId = await gatewayDeploymentTenantId()
    const subject = await resolveSubject(request, query, tenantId)
    const decision = await resolveMcpAccess(subject)

    return internalData(ROUTE_ID, toGatewayWire(decision))
  } catch (e) {
    return handleError(e)
  }
}
