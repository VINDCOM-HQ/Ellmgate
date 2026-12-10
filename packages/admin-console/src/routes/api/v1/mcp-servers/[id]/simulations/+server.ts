import { z } from "zod"
import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { mcpServerTable } from "#schema"
import { requireRole, validateCsrf } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { parseBody, handleError, ApiError } from "#lib/server/api-utils.ts"
import { resolveMcpAccess } from "#lib/server/mcp-access.ts"
import {
  EXACTLY_ONE_SUBJECT,
  assertPrincipalResolvable,
  hasExactlyOneSubject,
  simulateSubjectShape,
  toMcpAccessSubject,
} from "#lib/server/mcp-simulate-subject.ts"
import type { RequestHandler } from "./$types"
import { validationError } from "@vindcom/platform-core/http/api-error"

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const NO_STORE = { "Cache-Control": "no-store" }

const simulateSchema = z.strictObject(simulateSubjectShape).refine(hasExactlyOneSubject, EXACTLY_ONE_SUBJECT)

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    if (auth.session) validateCsrf(request, auth.session)

    const serverId = params.id?.trim() ?? ""
    if (!UUID_PATTERN.test(serverId)) throw validationError("id", "Must be a UUID")

    const body = await parseBody(request, simulateSchema)

    const serverRows = await db()
      .select({ id: mcpServerTable.id, slug: mcpServerTable.slug })
      .from(mcpServerTable)
      .where(and(eq(mcpServerTable.tenantId, auth.tenantId), eq(mcpServerTable.id, serverId)))
    if (!serverRows.some((row) => row.id === serverId)) throw new ApiError(404, "MCP server not found")

    const decision = await resolveMcpAccess(toMcpAccessSubject(auth.tenantId, body))
    assertPrincipalResolvable(decision)

    const allowedTools = decision.allowedTools.filter((entry) => entry.mcpServerId === serverId)
    const deniedTools = decision.deniedTools.filter((entry) => entry.mcpServerId === serverId)

    await recordConsoleChange(auth, request, 200, {
      fields: [],
      details: {
        operation: "mcp.grant.simulate",
        mcpServerId: serverId,
        allowedCount: allowedTools.length,
        deniedCount: deniedTools.length,
      },
    })

    return Response.json(
      {
        data: {
          policyVersion: decision.policyVersion,
          policySource: decision.policySource,
          principals: decision.principals,
          servers: decision.servers.filter((entry) => entry.mcpServerId === serverId),
          allowedTools,
          deniedTools,
        },
      },
      { headers: NO_STORE },
    )
  } catch (e) {
    return handleError(e)
  }
}
