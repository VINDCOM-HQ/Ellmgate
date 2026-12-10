import { AgentsMd } from "@vindcom/platform-core/schemas/agents-md"
import { requireRole } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { ApiError, handleError, parseBody } from "#lib/server/api-utils.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import { noStoreJson, publishAgentsMdChange, requireUuidParam } from "#lib/server/agents-md/http.ts"
import { deleteAgentsMdTemplate, getAgentsMdTemplate, updateAgentsMdTemplate } from "#lib/server/agents-md/templates.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, ["manage_ai", "view_configuration"])
    const id = requireUuidParam(params.id, "id")
    const template = await getAgentsMdTemplate(auth.tenantId, id)
    if (!template) throw new ApiError(404, "Template not found")
    return noStoreJson({ ...template, bytes: AgentsMd.contentByteLength(template.content) })
  } catch (e) {
    return withNoStore(handleError(e))
  }
}

export const PATCH: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const id = requireUuidParam(params.id, "id")
    const update = await parseBody(request, AgentsMd.TemplateUpdate)
    const change = await updateAgentsMdTemplate(auth.tenantId, auth.userId, id, update)
    if (!change.before || !change.after) throw new ApiError(404, "Template not found")
    await recordConsoleChange(auth, request, 200, {
      before: change.before,
      after: change.after,
      details: { section: "agents-md", entity: "template" },
    })
    publishAgentsMdChange(auth.tenantId)
    return noStoreJson({ ...change.after, bytes: AgentsMd.contentByteLength(change.after.content) })
  } catch (e) {
    return withNoStore(handleError(e))
  }
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const id = requireUuidParam(params.id, "id")
    const change = await deleteAgentsMdTemplate(auth.tenantId, id)
    if (!change.before) throw new ApiError(404, "Template not found")
    await recordConsoleChange(auth, request, 204, {
      before: change.before,
      after: null,
      details: { section: "agents-md", entity: "template" },
    })
    publishAgentsMdChange(auth.tenantId)
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return withNoStore(handleError(e))
  }
}
