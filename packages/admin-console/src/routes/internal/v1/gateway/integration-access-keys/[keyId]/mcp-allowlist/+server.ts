import type { RequestHandler } from "./$types"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { ApiError, handleError } from "#lib/server/api-utils.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { listGatewayMcpToolAllowlistEntries } from "#lib/server/gateway-mcp-tool-allowlist-store.ts"

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    requireGatewayService(request)
    const tenantId = await gatewayDeploymentTenantId()
    const keyId = params.keyId?.trim() ?? ""
    if (!UUID_RE.test(keyId)) throw validationError("keyId", "Must be a UUID")
    const kind = new URL(request.url).searchParams.getAll("capabilityKind")
    if (kind.length > 1 || (kind.length === 1 && kind[0] !== "client_function")) {
      throw validationError("capabilityKind", "Must be client_function")
    }
    const clientTools = kind[0] === "client_function"

    const result = await listGatewayMcpToolAllowlistEntries({
      tenantId,
      integrationAccessKeyId: keyId,
      ...(clientTools ? { capabilityKind: "client_function" } : {}),
    })

    if (!result.ok) {
      if (result.reasonCode === "missing_trusted_tenant") {
        throw new ApiError(503, "The deployment tenant is not configured", "service_unavailable")
      }
      if (result.reasonCode === "missing_integration_access_key") {
        throw new ApiError(404, "Integration access key not found", "not_found")
      }
      if (result.reasonCode === "client_authority_rejected") {
        throw new ApiError(403, "The caller may not read this allowlist", "forbidden")
      }
      throw new ApiError(503, "The MCP allowlist store is unavailable", "service_unavailable")
    }

    return internalData("gateway.integrationKeys.mcpAllowlist", {
      empty: result.empty,
      policyVersion: result.policyVersion,
      allowlistEntries: result.allowlistEntriesForHelper,
      ...(clientTools ? { blocklistEntries: result.blocklistEntriesForHelper ?? [] } : {}),
    })
  } catch (e) {
    return handleError(e)
  }
}
