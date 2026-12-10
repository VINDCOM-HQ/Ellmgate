import { z } from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { resolveActorUserId } from "#lib/server/actor-user.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { handleError, parseBody, parseInput } from "#lib/server/api-utils.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { loadShadowAi } from "#lib/server/enterprise/loaders/shadow-ai.ts"
import {
  CATALOGUE_ENTRY_RESOURCE,
  CATALOGUE_NO_STORE,
  CatalogueEntryBody,
  catalogueEntryDetails,
} from "#lib/server/shadow-ai-catalogue-http.ts"
import type { RequestHandler } from "./$types"

const NoQuery = z.strictObject({})

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireRole(request, ["manage_security", "view_configuration"])
    parseInput(NoQuery, Object.fromEntries(url.searchParams))
    await requireLicenseFeature(auth.tenantId, "shadowAi")
    const shadowAi = await loadShadowAi()
    const data = await shadowAi.listCatalogueEntries(auth.tenantId)
    return Response.json({ data }, { headers: CATALOGUE_NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const POST: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    parseInput(NoQuery, Object.fromEntries(url.searchParams))
    await requireLicenseFeature(auth.tenantId, "shadowAi")
    const body = await parseBody(request, CatalogueEntryBody)
    const shadowAi = await loadShadowAi()
    const record = await shadowAi.createCatalogueEntry({
      tenantId: auth.tenantId,
      userId: await resolveActorUserId(auth),
      entry: body.entry,
    })
    await recordConsoleChange(auth, request, 201, {
      action: "shadow_ai_catalogue_entry.create",
      resource: CATALOGUE_ENTRY_RESOURCE,
      resourceId: record.id,
      before: null,
      after: record,
      details: catalogueEntryDetails(record),
    })
    return Response.json({ data: record }, { status: 201, headers: CATALOGUE_NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
