import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { mcpServerGrantTable, mcpToolGrantTable } from "#schema"
import { requireRole, validateCsrf } from "#lib/server/auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { handleError, apiErrorResponse } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import type { RequestHandler } from "./$types"
import { validationError } from "@vindcom/platform-core/http/api-error"

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    if (auth.session) validateCsrf(request, auth.session)

    const grantId = params.id?.trim() ?? ""
    if (!UUID_PATTERN.test(grantId)) throw validationError("id", "Must be a UUID")

    const removedServerGrants = await db()
      .delete(mcpServerGrantTable)
      .where(and(eq(mcpServerGrantTable.tenantId, auth.tenantId), eq(mcpServerGrantTable.id, grantId)))
      .returning()
    const serverGrant = removedServerGrants.find((row) => row.id === grantId && row.tenantId === auth.tenantId)

    let level: "server" | "tool" | null = serverGrant ? "server" : null

    if (!serverGrant) {
      const removedToolGrants = await db()
        .delete(mcpToolGrantTable)
        .where(and(eq(mcpToolGrantTable.tenantId, auth.tenantId), eq(mcpToolGrantTable.id, grantId)))
        .returning()
      const toolGrant = removedToolGrants.find((row) => row.id === grantId && row.tenantId === auth.tenantId)
      level = toolGrant ? "tool" : null
    }

    if (!level) return apiErrorResponse({ status: 404, message: "Grant not found" })

    await auditLog(auth, request, 204, { details: { operation: "mcp.grant.delete", level } })
    ConfigPublisher.publishConfigChanged(auth.tenantId, "mcp-servers")
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}
