import { z } from "zod"
import { nowMs } from "@vindcom/admin-console-core/clock"
import { requireRole } from "#lib/server/auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { loadShadowAi } from "#lib/server/enterprise/loaders/shadow-ai.ts"
import { shadowAiCsvDownload, shadowAiExportFilename, shadowAiFindingsCsv } from "#lib/server/shadow-ai-export.ts"
import type { RequestHandler } from "./$types"

const Query = z.strictObject({ scope: z.enum(["all", "needs_action"]).default("all") })

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireRole(request, ["manage_security", "view_configuration"])
    const { scope } = parseInput(Query, Object.fromEntries(url.searchParams))
    await requireLicenseFeature(auth.tenantId, "shadowAi")
    const shadowAi = await loadShadowAi()
    const rows = await shadowAi.findingRows(auth.tenantId, scope)
    await auditLog(auth, request, 200, {
      forceLog: true,
      resource: "shadow_ai_findings",
      action: "export",
      details: { scope, format: "csv", rows: rows.length },
    })
    return shadowAiCsvDownload(shadowAiFindingsCsv(rows), shadowAiExportFilename(scope, new Date(nowMs())))
  } catch (e) {
    return handleError(e)
  }
}
