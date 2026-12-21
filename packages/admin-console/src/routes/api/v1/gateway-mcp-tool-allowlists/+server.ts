import { z } from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { recordConsoleChangeAtomically } from "#lib/server/console-change.ts"
import { createdResponse, handleError, parseBody } from "#lib/server/api-utils.ts"
import { withTenantDbTransaction } from "#db"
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
    return await createdOnce("gateway-mcp-tool-allowlists", request, auth, body, () =>
      withTenantDbTransaction(auth.tenantId, async () => {
        const prior = await listGatewayMcpToolAllowlistEntriesForAdmin({
          tenantId: auth.tenantId,
          integrationAccessKeyId: body.integrationAccessKeyId,
        })
        const result = await upsertGatewayMcpToolAllowlistEntry({
          tenantId: auth.tenantId,
          integrationAccessKeyId: body.integrationAccessKeyId,
          capabilityKind: body.capabilityKind,
          capabilityName: body.capabilityName,
          isAllowed: body.isAllowed,
          enabled: body.enabled,
        })
        if (!result.ok) throw gatewayStoreRefusal(result.reasonCode)
        const before = prior.ok ? (prior.entries.find((entry) => entry.id === result.entry.id) ?? null) : null
        await recordConsoleChangeAtomically(auth, request, 201, { resourceId: result.entry.id, before, after: result.entry })
        return createdResponse(request, result.entry.id, { data: result.entry })
      }),
    )
  } catch (e) {
    return handleError(e)
  }
}
