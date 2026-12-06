import { z } from "zod"
import { issuesValidationError, validationError } from "@vindcom/platform-core/http/api-error"
import { ApiError, handleError } from "#lib/server/api-utils.ts"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import { logger } from "#lib/server/server-logger.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import {
  MCP_OBSERVED_CATALOGUE_MAX_BODY_BYTES,
  ingestObservedMcpCatalogue,
  mcpObservedCatalogueBodySchema,
  observedCatalogueEvidence,
  type McpObservedCatalogueCode,
} from "#lib/server/mcp-observed-catalogue.ts"
import { readObservedCatalogue } from "#lib/server/mcp-observed-catalogue-store.ts"
import type { RequestHandler } from "./$types"

const ROUTE_ID = "gateway.mcpServers.observedCatalogue"

const NOT_FOUND_MESSAGE = "MCP server not found"

const STATUS_BY_CODE: Record<McpObservedCatalogueCode, number> = {
  not_found: 404,
  not_remote: 422,
  invalid_slug: 422,
  awaiting_credential: 409,
  observer_unresolved: 409,
  observed_not_applicable: 409,
  discovery_disabled: 503,
  blocked_target: 400,
  auth_required: 502,
  unreachable: 502,
  protocol_error: 502,
}

function requireUuid(value: string | undefined, label: string): string {
  const parsed = z.uuid().safeParse(value)
  if (!parsed.success) throw validationError(label, "Must be a UUID")
  return parsed.data
}

async function readJsonBody(request: Request): Promise<unknown> {
  const text = await request.text()
  if (text.trim() === "") return {}
  try {
    return JSON.parse(text)
  } catch {
    throw validationError("", "Must be a JSON object")
  }
}

function withinDeclaredSize(request: Request): boolean {
  const declared = request.headers.get("content-length")
  if (!declared) return true
  const length = Number.parseInt(declared, 10)
  return !Number.isFinite(length) || length <= MCP_OBSERVED_CATALOGUE_MAX_BODY_BYTES
}

export const PUT: RequestHandler = async ({ request, params }) => {
  try {
    requireGatewayService(request)

    const mcpServerId = requireUuid(params.id, "mcpServerId")
    if (!withinDeclaredSize(request)) throw new ApiError(413, "Observed catalogue body too large")

    const parsedBody = mcpObservedCatalogueBodySchema.safeParse(await readJsonBody(request))
    if (!parsedBody.success) {
      const fields = parsedBody.error.issues.map((issue) => `${issue.path.join(".") || "body"}:${issue.code}`)
      logger.warn("mcp observed catalogue refused", { mcpServerId, fields })
      throw issuesValidationError(parsedBody.error)
    }
    const body = parsedBody.data
    const tenantId = await gatewayDeploymentTenantId()

    const result = await ingestObservedMcpCatalogue({
      tenantId,
      mcpServerId,
      evidence: observedCatalogueEvidence(body),
    })

    if (result.error) {
      throw new ApiError(STATUS_BY_CODE[result.error.code] ?? 502, result.error.message, result.error.code)
    }

    const stored = await readObservedCatalogue(tenantId, mcpServerId)
    if (!stored) throw new ApiError(404, NOT_FOUND_MESSAGE, "not_found")
    return internalData(ROUTE_ID, stored)
  } catch (e) {
    return handleError(e)
  }
}
