import { PolicyBlock } from "@vindcom/platform-core/schemas/policy-block"
import { requireRole } from "#lib/server/auth.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { resolveAdminActor } from "#lib/server/enrollment/admin-actor.ts"
import { loadPolicyBlockSettings, savePolicyBlockSettings } from "#lib/server/policy-block-settings.ts"
import type { RequestHandler } from "./$types"

const NO_STORE = { "Cache-Control": "no-store" }

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_security", "view_configuration"])
    return Response.json({ data: await loadPolicyBlockSettings(auth.tenantId) }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    const update = await parseBody(request, PolicyBlock.Update)
    const actor = await resolveAdminActor(auth)
    const saved = await savePolicyBlockSettings(auth.tenantId, update, actor.userUuid)
    await recordConsoleChange(auth, request, 200, {
      resource: "policy_block_settings",
      resourceId: auth.tenantId,
      action: "policy_block_settings.updated",
      before: saved.before,
      after: saved.after,
      fields: PolicyBlock.changedFields(saved.before, saved.after),
    })
    void ConfigPublisher.publishConfigChanged(auth.tenantId, "policies")
    return Response.json({ data: saved.after }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
