import { requireRole } from "#lib/server/auth.ts"
import { recordConsoleChangeAtomically } from "#lib/server/console-change.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { withTenantDbTransaction } from "#db"
import {
  deleteGatewayMcpToolAllowlistEntryForAdmin,
  getGatewayMcpToolAllowlistEntryForAdmin,
} from "#lib/server/gateway-mcp-tool-allowlist-store.ts"
import { gatewayStoreRefusal } from "#lib/server/gateway-store-refusal.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, ["manage_ai", "view_configuration"])
    const result = await getGatewayMcpToolAllowlistEntryForAdmin({ tenantId: auth.tenantId, entryId: params.id })
    if (!result.ok) throw gatewayStoreRefusal(result.reasonCode)
    return Response.json({ data: result.entry }, { headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    return await withTenantDbTransaction(auth.tenantId, async () => {
      const current = await getGatewayMcpToolAllowlistEntryForAdmin({ tenantId: auth.tenantId, entryId: params.id })
      const result = await deleteGatewayMcpToolAllowlistEntryForAdmin({
        tenantId: auth.tenantId,
        entryId: params.id,
      })
      if (!result.ok) throw gatewayStoreRefusal(result.reasonCode)
      await recordConsoleChangeAtomically(auth, request, 204, {
        resourceId: params.id,
        before: current.ok ? current.entry : null,
        after: null,
      })
      return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } })
    })
  } catch (e) {
    return handleError(e)
  }
}
