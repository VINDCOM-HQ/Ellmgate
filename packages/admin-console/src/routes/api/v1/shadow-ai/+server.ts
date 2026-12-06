import { z } from "zod"
import { Page } from "@vindcom/platform-core/http/page"
import { requireRole } from "#lib/server/auth.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { loadShadowAi } from "#lib/server/enterprise/loaders/shadow-ai.ts"
import { pageResponse, paginate } from "#lib/server/paginate.ts"
import type { RequestHandler } from "./$types"

const ListQuery = z.strictObject({ ...Page.queryShape({ defaultLimit: 100, maxLimit: 500 }) })

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireRole(request, ["manage_security", "view_configuration"])
    const query = parseInput(ListQuery, Object.fromEntries(url.searchParams))
    await requireLicenseFeature(auth.tenantId, "shadowAi")
    const shadowAi = await loadShadowAi()
    const report = await shadowAi.fleetReport(auth.tenantId)
    return pageResponse(
      paginate(report.agents, query, {
        kind: "shadow-ai-agents",
        key: (agent) => [-Date.parse(agent.lastScannedAt), agent.id],
      }),
    )
  } catch (e) {
    return handleError(e)
  }
}
