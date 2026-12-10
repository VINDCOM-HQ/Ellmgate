import { z } from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { loadShadowAi } from "#lib/server/enterprise/loaders/shadow-ai.ts"
import { CATALOGUE_NO_STORE } from "#lib/server/shadow-ai-catalogue-http.ts"
import { shadowAiAgentPolicyContext } from "#lib/server/shadow-ai-agent-policy-context.ts"
import type { RequestHandler } from "./$types"

const NoQuery = z.strictObject({})

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireRole(request, ["manage_security", "view_configuration"])
    parseInput(NoQuery, Object.fromEntries(url.searchParams))
    await requireLicenseFeature(auth.tenantId, "shadowAi")
    const shadowAi = await loadShadowAi()
    return Response.json(
      { data: await shadowAi.deviceAgents(auth.tenantId, shadowAiAgentPolicyContext()) },
      { headers: CATALOGUE_NO_STORE },
    )
  } catch (e) {
    return handleError(e)
  }
}
