import { z } from "zod"
import { requireRole, validateCsrf } from "#lib/server/auth.ts"
import { createdResponse, handleError, parseBody } from "#lib/server/api-utils.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import {
  OFFICIAL_DOCUMENTATION,
  addDocumentationSource,
  listPinnedDocumentation,
} from "#lib/server/assistant-doc-sources.ts"
import type { RequestHandler } from "./$types"

const NO_STORE = { "Cache-Control": "no-store" }

const CreateBody = z.strictObject({
  name: z.string().min(1).max(80),
  url: z.string().min(1).max(2048),
})

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_platform")
    await requireLicenseFeature(auth.tenantId, "consoleAssistant")
    const sources = await listPinnedDocumentation(auth.tenantId)
    return Response.json({ data: { official: OFFICIAL_DOCUMENTATION, sources } }, { headers: NO_STORE })
  } catch (error) {
    return handleError(error)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_platform")
    await requireLicenseFeature(auth.tenantId, "consoleAssistant")
    if (auth.session) validateCsrf(request, auth.session)
    const body = await parseBody(request, CreateBody)
    const created = await addDocumentationSource(auth.tenantId, body)
    await recordConsoleChange(auth, request, 201, {
      resource: "assistant_doc_source",
      resourceId: created.id,
      action: "assistant.doc_source.created",
      before: null,
      after: { name: created.name, url: created.url },
      details: { section: "console-assistant", entity: "doc_source" },
    })
    return createdResponse(request, created.id, { data: created }, NO_STORE)
  } catch (error) {
    return handleError(error)
  }
}
