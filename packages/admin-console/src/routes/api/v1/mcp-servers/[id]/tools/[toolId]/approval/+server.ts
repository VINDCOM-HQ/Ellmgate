import { z } from "zod"
import { requireRole, validateCsrf } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { ApiError, handleError, parseBody } from "#lib/server/api-utils.ts"
import { applyMcpToolDecision, loadMcpToolForDecision } from "#lib/server/mcp-discovery-inventory.ts"
import { resolveObserverUserId } from "#lib/server/mcp-discovery-store.ts"
import { mcpDescriptionInjectionSignals } from "#lib/server/mcp-discovery-sanitise.ts"
import type { RequestHandler } from "./$types"
import { validationError } from "@vindcom/platform-core/http/api-error"

const NO_STORE = { "Cache-Control": "no-store" }

const definitionHashSchema = z.string().regex(/^[a-f0-9]{64}$/, "definitionHash must be 64 lower-case hex characters")

const decisionSchema = z
  .strictObject({
    state: z.enum(["approved", "blocked", "pending"]),
    definitionHash: definitionHashSchema.optional(),
  })
  .refine(
    (value) => value.state !== "approved" || value.definitionHash !== undefined,
    "Approving a tool requires the definitionHash you were shown",
  )

function requireUuid(value: string | undefined, label: string): string {
  const parsed = z.uuid().safeParse(value)
  if (!parsed.success) throw validationError(label, "Must be a UUID")
  return parsed.data
}

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    if (auth.session) validateCsrf(request, auth.session)

    const serverId = requireUuid(params.id, "id")
    const toolId = requireUuid(params.toolId, "toolId")
    const body = await parseBody(request, decisionSchema)

    const tool = await loadMcpToolForDecision({ tenantId: auth.tenantId, serverId, toolId })
    if (!tool) throw new ApiError(404, "MCP tool not found")

    if (body.state === "approved" && body.definitionHash !== tool.definitionHash) {
      throw new ApiError(
        409,
        "This tool's definition changed since it was shown to you. Review the new definition and approve that.",
        "hash_mismatch",
      )
    }

    const now = new Date()
    const injectionSignals = mcpDescriptionInjectionSignals(tool.descriptionRaw)

    const updated = await applyMcpToolDecision({
      tenantId: auth.tenantId,
      serverId,
      toolId,
      state: body.state,
      definitionHash: body.state === "approved" ? tool.definitionHash : null,
      approvedBy: body.state === "approved" ? await resolveObserverUserId(auth) : null,
      clearDrift: true,
      now,
    })

    if (updated === 0) {
      throw new ApiError(
        409,
        "This tool's definition changed while the decision was being applied. Review it again.",
        "hash_mismatch",
      )
    }

    await recordConsoleChange(auth, request, 200, {
      resourceKey: toolId,
      before: { approvalState: tool.approvalState, approvedDefinitionHash: tool.approvedDefinitionHash },
      after: {
        approvalState: body.state,
        approvedDefinitionHash: body.state === "approved" ? tool.definitionHash : null,
      },
      details: {
        operation: body.state === "approved" ? "mcp.tool.approve" : `mcp.tool.${body.state}`,
        mcpServerId: serverId,
        mcpToolId: toolId,
        toolName: tool.toolName,
        state: body.state,
        definitionHash: tool.definitionHash,
        injectionSignals,
      },
    })

    return Response.json(
      {
        data: {
          id: toolId,
          toolName: tool.toolName,
          approvalState: body.state,
          approvedDefinitionHash: body.state === "approved" ? tool.definitionHash : null,
          injectionSignals,
        },
      },
      { headers: NO_STORE },
    )
  } catch (e) {
    return handleError(e)
  }
}
