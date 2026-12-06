import { AgentsMd } from "@vindcom/platform-core/schemas/agents-md"
import { requireRole } from "#lib/server/auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { createdResponse, handleError, parseBody } from "#lib/server/api-utils.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import { templateAuditView } from "#lib/server/agents-md/content.ts"
import { noStoreJson, publishAgentsMdChange } from "#lib/server/agents-md/http.ts"
import { createAgentsMdTemplate, listAgentsMdTemplates } from "#lib/server/agents-md/templates.ts"
import type { RequestHandler } from "./$types"
import { createdOnce } from "#lib/server/created-once.ts"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_ai", "view_configuration"])
    return noStoreJson(await listAgentsMdTemplates(auth.tenantId))
  } catch (e) {
    return withNoStore(handleError(e))
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const input = await parseBody(request, AgentsMd.TemplateCreate)
    return await createdOnce("agents-md.templates", request, auth, input, async () => {
      const change = await createAgentsMdTemplate(auth.tenantId, auth.userId, input)
      if (!change.after) throw new Error("AGENTS.md template was not created")
      await auditLog(auth, request, 201, {
        details: { section: "agents-md", entity: "template", before: null, after: templateAuditView(change.after) },
      })
      publishAgentsMdChange(auth.tenantId)
      return createdResponse(request, change.after.id, { data: change.after }, { "Cache-Control": "no-store" })
    })
  } catch (e) {
    return withNoStore(handleError(e))
  }
}
