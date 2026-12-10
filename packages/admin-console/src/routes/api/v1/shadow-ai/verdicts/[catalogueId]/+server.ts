import { z } from "zod"
import { ShadowAiAssessment } from "@vindcom/platform-core/schemas/shadow-ai-assessment"
import { requireRole } from "#lib/server/auth.ts"
import { resolveActorUserId } from "#lib/server/actor-user.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { ApiError, handleError, parseBody, parseInput } from "#lib/server/api-utils.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { loadShadowAi } from "#lib/server/enterprise/loaders/shadow-ai.ts"
import { CATALOGUE_NO_STORE, VERDICT_RESOURCE } from "#lib/server/shadow-ai-catalogue-http.ts"
import type { RequestHandler } from "./$types"

const Params = z.strictObject({ catalogueId: ShadowAiAssessment.ClassifiableId })
const NoQuery = z.strictObject({})

type ShadowAi = Awaited<ReturnType<typeof loadShadowAi>>

async function currentVerdict(shadowAi: ShadowAi, tenantId: string, catalogueId: string) {
  const verdicts = await shadowAi.listVerdicts(tenantId)
  return verdicts.find((verdict) => verdict.catalogueId === catalogueId) ?? null
}

export const PUT: RequestHandler = async ({ request, params, url }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    const { catalogueId } = parseInput(Params, params)
    parseInput(NoQuery, Object.fromEntries(url.searchParams))
    await requireLicenseFeature(auth.tenantId, "shadowAi")
    const body = await parseBody(request, ShadowAiAssessment.VerdictBody)
    const shadowAi = await loadShadowAi()
    const previous = await currentVerdict(shadowAi, auth.tenantId, catalogueId)
    const record = await shadowAi.setVerdict({
      tenantId: auth.tenantId,
      userId: await resolveActorUserId(auth),
      catalogueId,
      decision: body.decision,
      reason: body.reason,
    })
    await recordConsoleChange(auth, request, 200, {
      action: "shadow_ai_verdict.set",
      resource: VERDICT_RESOURCE,
      resourceKey: catalogueId,
      before: previous,
      after: record,
      details: { decision: record.decision, reasonGiven: record.reason !== undefined },
    })
    return Response.json({ data: record }, { headers: CATALOGUE_NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const DELETE: RequestHandler = async ({ request, params, url }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    const { catalogueId } = parseInput(Params, params)
    parseInput(NoQuery, Object.fromEntries(url.searchParams))
    await requireLicenseFeature(auth.tenantId, "shadowAi")
    const shadowAi = await loadShadowAi()
    const previous = await currentVerdict(shadowAi, auth.tenantId, catalogueId)
    if (!(await shadowAi.clearVerdict(auth.tenantId, catalogueId)))
      throw new ApiError(404, "No verdict is set for this catalogue entry")
    await recordConsoleChange(auth, request, 200, {
      action: "shadow_ai_verdict.clear",
      resource: VERDICT_RESOURCE,
      resourceKey: catalogueId,
      before: previous,
      after: null,
    })
    return Response.json({ data: { cleared: true } }, { headers: CATALOGUE_NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
