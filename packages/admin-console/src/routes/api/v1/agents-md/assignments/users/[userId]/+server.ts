import { AgentsMd } from "@vindcom/platform-core/schemas/agents-md"
import { requireRole } from "#lib/server/auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import { noStoreJson, publishAgentsMdChange, requireUuidParam } from "#lib/server/agents-md/http.ts"
import { removeAgentsMdUserAssignment, setAgentsMdUserAssignment } from "#lib/server/agents-md/assignments.ts"
import type { RequestHandler } from "./$types"

export const PATCH: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const userId = requireUuidParam(params.userId, "userId")
    const body = await parseBody(request, AgentsMd.TemplateReference)
    const change = await setAgentsMdUserAssignment(auth.tenantId, userId, body.templateId)
    await auditLog(auth, request, 200, {
      details: { section: "agents-md", entity: "user-assignment", before: change.before, after: change.after },
    })
    publishAgentsMdChange(auth.tenantId)
    return noStoreJson(change.after)
  } catch (e) {
    return withNoStore(handleError(e))
  }
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const userId = requireUuidParam(params.userId, "userId")
    const change = await removeAgentsMdUserAssignment(auth.tenantId, userId)
    if (change.before) {
      await auditLog(auth, request, 204, {
        details: { section: "agents-md", entity: "user-assignment", before: change.before, after: null },
      })
      publishAgentsMdChange(auth.tenantId)
    }
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return withNoStore(handleError(e))
  }
}
