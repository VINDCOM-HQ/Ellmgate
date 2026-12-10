import { AgentsMd } from "@vindcom/platform-core/schemas/agents-md"
import { requireRole } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import { noStoreJson, publishAgentsMdChange } from "#lib/server/agents-md/http.ts"
import { listAgentsMdRoleAssignments, replaceAgentsMdRoleAssignments } from "#lib/server/agents-md/assignments.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_ai", "view_configuration"])
    return noStoreJson(await listAgentsMdRoleAssignments(auth.tenantId))
  } catch (e) {
    return withNoStore(handleError(e))
  }
}

export const PATCH: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const body = await parseBody(request, AgentsMd.RoleAssignments)
    const change = await replaceAgentsMdRoleAssignments(auth.tenantId, body.assignments)
    await recordConsoleChange(auth, request, 200, {
      before: { assignments: change.before },
      after: { assignments: change.after },
      details: { section: "agents-md", entity: "role-assignments" },
    })
    publishAgentsMdChange(auth.tenantId)
    return noStoreJson(change.after)
  } catch (e) {
    return withNoStore(handleError(e))
  }
}
