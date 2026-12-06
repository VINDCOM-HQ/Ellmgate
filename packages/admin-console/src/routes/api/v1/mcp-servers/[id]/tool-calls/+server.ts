import { z } from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { ApiError, handleError, parseInput } from "#lib/server/api-utils.ts"
import { pageResponse } from "#lib/server/paginate.ts"
import { McpToolCallsQuery, listMcpToolCalls } from "#lib/server/mcp-tool-call-captures.ts"
import { mcpServerExistsForTenant } from "#lib/server/mcp-tool-call-capture-access.ts"
import { validationError } from "@vindcom/platform-core/http/api-error"
import type { RequestHandler } from "./$types"

const NO_STORE = { "Cache-Control": "no-store" }

function requireServerId(value: string | undefined): string {
  const parsed = z.uuid().safeParse(value)
  if (!parsed.success) throw validationError("id", "Must be a UUID")
  return parsed.data
}

export const GET: RequestHandler = async ({ request, params, url }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const serverId = requireServerId(params.id)
    const query = parseInput(McpToolCallsQuery, Object.fromEntries(url.searchParams))
    if (!(await mcpServerExistsForTenant(auth.tenantId, serverId))) throw new ApiError(404, "MCP server not found")

    const page = await listMcpToolCalls(auth.tenantId, serverId, query)
    await auditLog(auth, request, 200, {
      forceLog: true,
      details: { operation: "mcp.server.tool_calls.read", returned: page.data.length },
    })
    return pageResponse(page, NO_STORE)
  } catch (e) {
    return handleError(e)
  }
}
