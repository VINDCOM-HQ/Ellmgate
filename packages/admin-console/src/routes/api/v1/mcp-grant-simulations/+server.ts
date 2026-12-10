import { z } from "zod"
import { requireRole, validateCsrf } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { parseBody, handleError } from "#lib/server/api-utils.ts"
import { resolveMcpAccess } from "#lib/server/mcp-access.ts"
import {
  EXACTLY_ONE_SUBJECT,
  assertPrincipalResolvable,
  hasExactlyOneSubject,
  simulateSubjectShape,
  toMcpAccessSubject,
} from "#lib/server/mcp-simulate-subject.ts"
import type { RequestHandler } from "./$types"

const NO_STORE = { "Cache-Control": "no-store" }

const simulateSchema = z
  .strictObject({ ...simulateSubjectShape, mcpServerId: z.uuid().optional() })
  .refine(hasExactlyOneSubject, EXACTLY_ONE_SUBJECT)

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    if (auth.session) validateCsrf(request, auth.session)
    const body = await parseBody(request, simulateSchema)

    const decision = await resolveMcpAccess(toMcpAccessSubject(auth.tenantId, body))
    assertPrincipalResolvable(decision)

    const scoped = body.mcpServerId
    const servers = scoped ? decision.servers.filter((entry) => entry.mcpServerId === scoped) : decision.servers
    const allowedTools = scoped
      ? decision.allowedTools.filter((entry) => entry.mcpServerId === scoped)
      : decision.allowedTools
    const deniedTools = scoped
      ? decision.deniedTools.filter((entry) => entry.mcpServerId === scoped)
      : decision.deniedTools

    await recordConsoleChange(auth, request, 200, {
      fields: [],
      details: {
        operation: "mcp.grant.simulate",
        principalTypes: decision.principals.map((entry) => entry.principalType),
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
          servers,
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
