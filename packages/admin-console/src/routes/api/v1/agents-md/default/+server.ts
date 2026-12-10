import { AgentsMd } from "@vindcom/platform-core/schemas/agents-md"
import { requireRole } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import { noStoreJson, publishAgentsMdChange } from "#lib/server/agents-md/http.ts"
import { setAgentsMdDefault, type AgentsMdTemplateRecord } from "#lib/server/agents-md/templates.ts"
import type { RequestHandler } from "./$types"

function defaultView(template: AgentsMdTemplateRecord | null) {
  return { templateId: template?.id ?? null }
}

export const PATCH: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const body = await parseBody(request, AgentsMd.DefaultUpdate)
    const change = await setAgentsMdDefault(auth.tenantId, auth.userId, body.templateId)
    const before = defaultView(change.before)
    const after = defaultView(change.after)
    if (before.templateId !== after.templateId) {
      await recordConsoleChange(auth, request, 200, {
        before,
        after,
        details: { section: "agents-md", entity: "default" },
      })
      publishAgentsMdChange(auth.tenantId)
    }
    return noStoreJson({ templateId: after.templateId })
  } catch (e) {
    return withNoStore(handleError(e))
  }
}
