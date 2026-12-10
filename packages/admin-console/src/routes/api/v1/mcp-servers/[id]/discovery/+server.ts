import { z } from "zod"
import { requireAuth, requireRole, validateCsrf } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { ApiError, handleError, parseBody, apiErrorResponse } from "#lib/server/api-utils.ts"
import { runMcpDiscovery, type McpDiscoveryErrorCode, type McpDiscoveryOutcome } from "#lib/server/mcp-discovery.ts"
import { readMcpDiscoveryRecord } from "#lib/server/mcp-discovery-inventory.ts"
import type { RequestHandler } from "./$types"
import { validationError } from "@vindcom/platform-core/http/api-error"

const NO_STORE = { "Cache-Control": "no-store" }

const MASKED_SENTINEL = "••••••"

const HEADER_VALUE_PATTERN = /^[\t\x20-\x7e]+$/

const observerCredentialSchema = z
  .string()
  .min(8)
  .max(8192)
  .refine((value) => value !== MASKED_SENTINEL, "A masked value cannot be used as a discovery credential")
  .refine((value) => HEADER_VALUE_PATTERN.test(value), "The discovery credential contains unsupported characters")

const runDiscoverySchema = z
  .strictObject({
    observerAccessToken: observerCredentialSchema.optional(),
  })
  .default({})

const STATUS_BY_ERROR: Record<McpDiscoveryErrorCode, number> = {
  not_found: 404,
  not_remote: 422,
  invalid_slug: 422,
  awaiting_credential: 409,
  observer_unresolved: 409,
  observed_not_applicable: 409,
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

function catalogueFields(outcome: McpDiscoveryOutcome): string[] {
  const changes = [outcome.added, outcome.removed, outcome.definitionDrift, outcome.descriptionDrift]
  return changes.some((names) => names.length > 0) ? ["tools"] : []
}

function present(outcome: McpDiscoveryOutcome): Record<string, unknown> {
  return {
    status: outcome.status,
    catalogueVersion: outcome.catalogueVersion,
    catalogueHash: outcome.catalogueHash,
    added: outcome.added,
    removed: outcome.removed,
    notObserved: outcome.notObserved,
    definitionDrift: outcome.definitionDrift,
    descriptionDrift: outcome.descriptionDrift,
    rejected: outcome.rejected,
    flaggedDescriptions: outcome.flaggedDescriptions,
    unchanged: outcome.unchanged,
    truncated: outcome.truncated,
    observedByUserId: outcome.observedByUserId,
    discoveryCredentialMode: outcome.discoveryCredentialMode,
    authorizationServer: outcome.authorizationServer,
  }
}

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    if (auth.session) validateCsrf(request, auth.session)

    const serverId = requireUuid(params.id, "id")
    const body = await parseBody(request, runDiscoverySchema)

    const outcome = await runMcpDiscovery({
      tenantId: auth.tenantId,
      serverId,
      actor: {
        userId: auth.userId,
        subjectSpace: auth.subjectSpace,
        email: auth.email,
        isInteractive: auth.session !== null,
      },
      ...(body.observerAccessToken ? { observerAccessToken: body.observerAccessToken } : {}),
    })

    const status = outcome.error ? (STATUS_BY_ERROR[outcome.error.code] ?? 502) : 200

    await recordConsoleChange(auth, request, status, {
      fields: catalogueFields(outcome),
      details: {
        operation: "mcp.tools.refresh",
        mcpServerId: serverId,
        discoveryStatus: outcome.status,
        discoveryCredentialMode: outcome.discoveryCredentialMode,
        observedByUserId: outcome.observedByUserId,
        catalogueVersion: outcome.catalogueVersion,
        added: outcome.added.length,
        removed: outcome.removed.length,
        definitionDrift: outcome.definitionDrift,
        descriptionDrift: outcome.descriptionDrift,
        flaggedDescriptions: outcome.flaggedDescriptions,
        rejected: outcome.rejected.length,
        truncated: outcome.truncated,
        ...(outcome.error ? { errorCode: outcome.error.code } : {}),
      },
    })

    if (outcome.error) {
      return apiErrorResponse(
        {
          status: status,
          code: outcome.error.code,
          message: outcome.error.message,
          details: { data: present(outcome) },
        },
        NO_STORE,
      )
    }

    return Response.json({ data: present(outcome) }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAuth(request)
    const serverId = requireUuid(params.id, "id")
    const record = await readMcpDiscoveryRecord(auth.tenantId, serverId)
    if (!record) throw new ApiError(404, "This MCP server has not been discovered yet")
    return Response.json({ data: record }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
