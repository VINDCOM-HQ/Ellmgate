import { z } from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { resolveActorUserId } from "#lib/server/actor-user.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { ApiError, handleError, parseBody, parseInput } from "#lib/server/api-utils.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { loadShadowAi } from "#lib/server/enterprise/loaders/shadow-ai.ts"
import {
  CATALOGUE_ENTRY_RESOURCE,
  CATALOGUE_NO_STORE,
  CatalogueEntryBody,
  catalogueEntryDetails,
} from "#lib/server/shadow-ai-catalogue-http.ts"
import type { RequestHandler } from "./$types"

const Params = z.strictObject({ id: z.string().uuid() })
const NoQuery = z.strictObject({})
const NOT_FOUND = "Shadow AI catalogue entry not found"

type ShadowAi = Awaited<ReturnType<typeof loadShadowAi>>

async function currentEntry(shadowAi: ShadowAi, tenantId: string, id: string) {
  const records = await shadowAi.listCatalogueEntries(tenantId)
  return records.find((record) => record.id === id) ?? null
}

export const PUT: RequestHandler = async ({ request, params, url }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    const { id } = parseInput(Params, params)
    parseInput(NoQuery, Object.fromEntries(url.searchParams))
    await requireLicenseFeature(auth.tenantId, "shadowAi")
    const body = await parseBody(request, CatalogueEntryBody)
    const shadowAi = await loadShadowAi()
    const previous = await currentEntry(shadowAi, auth.tenantId, id)
    const record = await shadowAi.updateCatalogueEntry({
      tenantId: auth.tenantId,
      userId: await resolveActorUserId(auth),
      id,
      entry: body.entry,
    })
    if (!record) throw new ApiError(404, NOT_FOUND)
    await recordConsoleChange(auth, request, 200, {
      action: "shadow_ai_catalogue_entry.update",
      resource: CATALOGUE_ENTRY_RESOURCE,
      resourceId: record.id,
      before: previous,
      after: record,
      details: catalogueEntryDetails(record),
    })
    return Response.json({ data: record }, { headers: CATALOGUE_NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const DELETE: RequestHandler = async ({ request, params, url }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    const { id } = parseInput(Params, params)
    parseInput(NoQuery, Object.fromEntries(url.searchParams))
    await requireLicenseFeature(auth.tenantId, "shadowAi")
    const shadowAi = await loadShadowAi()
    const previous = await currentEntry(shadowAi, auth.tenantId, id)
    if (!(await shadowAi.deleteCatalogueEntry(auth.tenantId, id))) throw new ApiError(404, NOT_FOUND)
    await recordConsoleChange(auth, request, 200, {
      action: "shadow_ai_catalogue_entry.delete",
      resource: CATALOGUE_ENTRY_RESOURCE,
      resourceId: id,
      before: previous,
      after: null,
    })
    return Response.json({ data: { deleted: true } }, { headers: CATALOGUE_NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
