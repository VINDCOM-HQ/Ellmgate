import { z } from "zod"
import { ShadowAiAssessment } from "@vindcom/platform-core/schemas/shadow-ai-assessment"
import { requireRole } from "#lib/server/auth.ts"
import { resolveActorUserId } from "#lib/server/actor-user.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { handleError, parseBody, parseInput } from "#lib/server/api-utils.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { loadShadowAi } from "#lib/server/enterprise/loaders/shadow-ai.ts"
import { CATALOGUE_NO_STORE, FINDING_STATE_RESOURCE } from "#lib/server/shadow-ai-catalogue-http.ts"
import type { RequestHandler } from "./$types"

const Params = z.strictObject({ id: z.string().uuid() })
const NoQuery = z.strictObject({})

export const PUT: RequestHandler = async ({ request, params, url }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    const { id } = parseInput(Params, params)
    parseInput(NoQuery, Object.fromEntries(url.searchParams))
    await requireLicenseFeature(auth.tenantId, "shadowAi")
    const body = await parseBody(request, ShadowAiAssessment.StateBody)
    const shadowAi = await loadShadowAi()
    const lifecycle = await shadowAi.setFindingState({
      tenantId: auth.tenantId,
      userId: await resolveActorUserId(auth),
      findingId: id,
      componentId: body.componentId,
      status: body.status,
      reason: body.reason,
      expiresAt: body.expiresAt,
    })
    await recordConsoleChange(auth, request, 200, {
      action: "shadow_ai_finding.state",
      resource: FINDING_STATE_RESOURCE,
      resourceId: id,
      resourceKey: `${id}:${body.componentId}`,
      before: null,
      after: lifecycle,
      details: {
        componentId: body.componentId,
        status: body.status,
        reasonGiven: body.reason !== undefined,
        expiryGiven: body.expiresAt !== undefined,
      },
    })
    return Response.json({ data: lifecycle }, { headers: CATALOGUE_NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
