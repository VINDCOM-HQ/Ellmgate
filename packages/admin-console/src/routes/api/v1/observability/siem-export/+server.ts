import { nowMs } from "@vindcom/admin-console-core/clock"
import { z } from "zod"
import { requirePermission } from "#lib/server/department-auth.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { runManualSiemExport } from "#lib/server/siem-export.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { createdOnce } from "#lib/server/created-once.ts"
import type { RequestHandler } from "./$types"
import { HouseTimestamp } from "@vindcom/platform-core/schemas/house-timestamp"

const bodySchema = z
  .strictObject({
    includeAudit: z.boolean().default(true),
    includeLogs: z.boolean().default(true),
    hours: z.number().int().min(1).max(168).default(24),
    since: HouseTimestamp.Schema.optional(),
    until: HouseTimestamp.Schema.optional(),
  })
  .refine((body) => (body.since === undefined) === (body.until === undefined), {
    message: "Provide both since and until for a custom time range",
  })

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requirePermission(request, "manage_observability_dashboards")
    await requireLicenseFeature(auth.tenantId, "siemExport")
    const body = await parseBody(request, bodySchema)
    if (body.includeAudit) await requireLicenseFeature(auth.tenantId, "auditExport")
    return await createdOnce("observability.siem-export", request, auth, body, async () => {
      const until = body.until ? new Date(body.until) : new Date(nowMs())
      const since = body.since ? new Date(body.since) : new Date(until.getTime() - body.hours * 60 * 60_000)
      const result = await runManualSiemExport({
        tenantId: auth.tenantId,
        includeAudit: body.includeAudit,
        includeLogs: body.includeLogs,
        since,
        until,
      })
      await recordConsoleChange(auth, request, 202, {
        resource: "siem_export",
        action: "siem_export.run",
        fields: [],
        details: {
          includeAudit: body.includeAudit,
          includeLogs: body.includeLogs,
          hours: body.hours,
          since: since.toISOString(),
          until: until.toISOString(),
          exportedLines: result.exportedLines,
          batchId: result.batchId,
        },
      })
      return Response.json(
        { data: { ...result, since: since.toISOString(), until: until.toISOString() } },
        { status: 202, headers: { "cache-control": "no-store" } },
      )
    })
  } catch (e) {
    return handleError(e)
  }
}
