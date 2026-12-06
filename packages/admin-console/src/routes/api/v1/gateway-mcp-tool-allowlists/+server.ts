import { z } from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { ApiError, createdResponse, handleError, parseBody } from "#lib/server/api-utils.ts"
import {
  listGatewayMcpToolAllowlistEntriesForAdmin,
  upsertGatewayMcpToolAllowlistEntry,
} from "#lib/server/gateway-mcp-tool-allowlist-store.ts"
import { gatewayMcpToolAllowlistCapabilityKinds } from "#schema"
import { gatewayStoreRefusal } from "#lib/server/gateway-store-refusal.ts"
import type { RequestHandler } from "./$types"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { createdOnce } from "#lib/server/created-once.ts"

const createSchema = z
  .object({
    integrationAccessKeyId: z.string().uuid(),
    capabilityKind: z.enum(gatewayMcpToolAllowlistCapabilityKinds),
    capabilityName: z.string().min(1).max(128),
    isAllowed: z.boolean().optional(),
    enabled: z.boolean().optional(),
  })
  .strict()

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireRole(request, ["manage_ai", "view_configuration"])
    const keyId = url.searchParams.get("integrationAccessKeyId")
    if (!keyId) {
      throw validationError("integrationAccessKeyId", "Required")
    }
    const result = await listGatewayMcpToolAllowlistEntriesForAdmin({
      tenantId: auth.tenantId,
      integrationAccessKeyId: keyId,
    })
    if (!result.ok) {
      throw gatewayStoreRefusal(result.reasonCode)
    }
    return Response.json({ data: result.entries })
  } catch (e) {
    return handleError(e)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const body = await parseBody(request, createSchema)
    return await createdOnce("gateway-mcp-tool-allowlists", request, auth, body, async () => {
      const result = await upsertGatewayMcpToolAllowlistEntry({
        tenantId: auth.tenantId,
        integrationAccessKeyId: body.integrationAccessKeyId,
        capabilityKind: body.capabilityKind,
        capabilityName: body.capabilityName,
        isAllowed: body.isAllowed,
        enabled: body.enabled,
      })
      if (!result.ok) {
        throw gatewayStoreRefusal(result.reasonCode)
      }
      await auditLog(auth, request, 201)
      return createdResponse(request, result.entry.id, { data: result.entry })
    })
  } catch (e) {
    return handleError(e)
  }
}
