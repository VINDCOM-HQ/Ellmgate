import { z } from "zod"
import { requireRole, validateCsrf } from "#lib/server/auth.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { removeDocumentationSource } from "#lib/server/assistant-doc-sources.ts"
import type { RequestHandler } from "./$types"

const Params = z.strictObject({ sourceId: z.string().uuid() })

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_platform")
    await requireLicenseFeature(auth.tenantId, "consoleAssistant")
    if (auth.session) validateCsrf(request, auth.session)
    const { sourceId } = parseInput(Params, params)
    const removed = await removeDocumentationSource(auth.tenantId, sourceId)
    await recordConsoleChange(auth, request, 204, {
      resource: "assistant_doc_source",
      resourceId: sourceId,
      action: "assistant.doc_source.deleted",
      before: { name: removed.name, url: removed.url },
      after: null,
      details: { section: "console-assistant", entity: "doc_source" },
    })
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    return handleError(error)
  }
}
