import { z } from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { loadShadowAi } from "#lib/server/enterprise/loaders/shadow-ai.ts"
import { sbomDownload } from "#lib/server/shadow-ai-sbom.ts"
import type { RequestHandler } from "./$types"

const NoQuery = z.strictObject({})

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireRole(request, ["manage_security", "view_configuration"])
    parseInput(NoQuery, Object.fromEntries(url.searchParams))
    await requireLicenseFeature(auth.tenantId, "shadowAi")
    const shadowAi = await loadShadowAi()
    const sbom = await shadowAi.fleetSbom(auth.tenantId)
    await auditLog(auth, request, 200, {
      forceLog: true,
      resource: "shadow_ai_sbom",
      action: "export",
      details: { scope: "fleet", components: sbom.componentCount },
    })
    return sbomDownload(sbom)
  } catch (e) {
    return handleError(e)
  }
}
