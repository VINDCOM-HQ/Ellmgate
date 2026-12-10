import { DocumentSettings } from "@vindcom/platform-core/schemas/document-settings"
import { requireRole, validateCsrf } from "#lib/server/auth.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { requireIfMatch } from "#lib/server/conditional-request.ts"
import { resolveAdminActor } from "#lib/server/enrollment/admin-actor.ts"
import {
  readDocumentSettings,
  saveDocumentSettings,
  type VersionedDocumentSettings,
} from "#lib/server/document-settings-store.ts"
import type { RequestHandler } from "./$types"

const AUDIT_KEYS = ["pagePreviewsToModel"]

function settingsResponse(settings: VersionedDocumentSettings): Response {
  return Response.json({ data: settings.view }, { headers: { "Cache-Control": "no-store", ETag: settings.etag } })
}

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_security", "view_configuration"])
    return settingsResponse(await readDocumentSettings(auth.tenantId))
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    if (auth.session) validateCsrf(request, auth.session)
    const update = await parseBody(request, DocumentSettings.Update)
    const precondition = requireIfMatch(request)
    const actor = await resolveAdminActor(auth)
    const saved = await saveDocumentSettings(auth.tenantId, precondition, update, actor.userUuid)
    await recordConsoleChange(auth, request, 200, {
      resource: "document_settings",
      resourceId: saved.rowId,
      action: "document_settings.updated",
      before: saved.before,
      after: saved.view,
      keys: AUDIT_KEYS,
    })
    void ConfigPublisher.publishConfigChanged(auth.tenantId, "document-settings")
    return settingsResponse(saved)
  } catch (e) {
    return handleError(e)
  }
}
