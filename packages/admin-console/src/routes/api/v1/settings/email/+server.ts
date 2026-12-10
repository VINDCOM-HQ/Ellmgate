import { MailSettings } from "@vindcom/platform-core/schemas/mail-settings"
import { requireRole, validateCsrf } from "#lib/server/auth.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { resolveAdminActor } from "#lib/server/enrollment/admin-actor.ts"
import { loadMailSettings, saveMailSettings } from "#lib/server/email/mail-settings-store.ts"
import { MAIL_NO_STORE } from "#lib/server/email/mail-settings-http.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_platform", "view_configuration"])
    return Response.json({ data: await loadMailSettings(auth.tenantId) }, { headers: MAIL_NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_platform")
    if (auth.session) validateCsrf(request, auth.session)
    const update = await parseBody(request, MailSettings.Update)
    const actor = await resolveAdminActor(auth)
    const saved = await saveMailSettings(auth.tenantId, update, actor.userUuid)
    await recordConsoleChange(auth, request, 200, {
      resource: "email_settings",
      resourceId: auth.tenantId,
      action: "email_settings.updated",
      before: saved.before,
      after: saved.after,
      fields: saved.password === "kept" ? [] : ["password"],
      details: { password: saved.password },
    })
    return Response.json({ data: saved.after }, { headers: MAIL_NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
