import { z } from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { ApiError, handleError, parseInput } from "#lib/server/api-utils.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { loadShadowAi } from "#lib/server/enterprise/loaders/shadow-ai.ts"
import { sbomDownload } from "#lib/server/shadow-ai-sbom.ts"
import type { RequestHandler } from "./$types"

const Params = z.strictObject({ id: z.string().uuid() })
const NoQuery = z.strictObject({})

export const GET: RequestHandler = async ({ request, params, url }) => {
  try {
    const auth = await requireRole(request, ["manage_security", "view_configuration"])
    const { id } = parseInput(Params, params)
    parseInput(NoQuery, Object.fromEntries(url.searchParams))
    await requireLicenseFeature(auth.tenantId, "shadowAi")
    const shadowAi = await loadShadowAi()
    const sbom = await shadowAi.deviceSbom(auth.tenantId, id)
    if (!sbom) throw new ApiError(404, "Shadow AI device not found")
    await auditLog(auth, request, 200, {
      forceLog: true,
      resource: "shadow_ai_sbom",
      resourceId: id,
      action: "export",
      details: { scope: "device", components: sbom.componentCount },
    })
    return sbomDownload(sbom)
  } catch (e) {
    return handleError(e)
  }
}
