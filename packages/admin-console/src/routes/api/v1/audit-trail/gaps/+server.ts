import { z } from "zod"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { requireAuditTrailLicense } from "#lib/server/observability-license.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { AUDIT_TRAIL_VIEW_PERMISSIONS } from "#lib/access-permissions.ts"
import { queryAuditGapSummary } from "#lib/server/audit-gap-query.ts"
import type { RequestHandler } from "./$types"

const deviceFilterSchema = z.string().trim().min(1).max(256).optional()

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireAnyPermission(request, AUDIT_TRAIL_VIEW_PERMISSIONS)
    await requireAuditTrailLicense(auth.tenantId)
    const deviceId = parseInput(deviceFilterSchema, url.searchParams.get("deviceId") ?? undefined)
    const summary = await queryAuditGapSummary(auth.tenantId, deviceId ? { deviceId } : {})
    return Response.json(
      {
        data: {
          devices: summary.devices,
          summary: {
            deviceCount: summary.deviceCount,
            gapCount: summary.gapCount,
            missingEventCount: summary.missingEventCount,
          },
          truncated: summary.truncated,
        },
      },
      { headers: { "Cache-Control": "no-store" } },
    )
  } catch (e) {
    return handleError(e)
  }
}
