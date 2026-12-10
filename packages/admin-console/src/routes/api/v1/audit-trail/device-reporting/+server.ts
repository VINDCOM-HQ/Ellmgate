import { z } from "zod"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { requireAuditTrailLicense } from "#lib/server/observability-license.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { queryDeviceReporting } from "#lib/server/audit-destinations.ts"
import { AUDIT_TRAIL_VIEW_PERMISSIONS } from "#lib/access-permissions.ts"
import type { RequestHandler } from "./$types"

const Query = z.strictObject({
  limit: z
    .string()
    .regex(/^[0-9]{1,3}$/)
    .transform(Number)
    .pipe(z.number().int().min(1).max(500))
    .optional(),
})

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireAnyPermission(request, AUDIT_TRAIL_VIEW_PERMISSIONS)
    const query = parseInput(Query, Object.fromEntries(url.searchParams))
    await requireAuditTrailLicense(auth.tenantId)
    const report = await queryDeviceReporting(auth.tenantId, query.limit === undefined ? {} : { limit: query.limit })
    return Response.json({ data: report }, { headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}
