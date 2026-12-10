import { z } from "zod"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { readAuditNotices } from "#lib/server/audit-notices.ts"
import { AUDIT_TRAIL_VIEW_PERMISSIONS } from "#lib/access-permissions.ts"
import type { RequestHandler } from "./$types"

const NoQuery = z.strictObject({})

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireAnyPermission(request, AUDIT_TRAIL_VIEW_PERMISSIONS)
    parseInput(NoQuery, Object.fromEntries(url.searchParams))
    return Response.json({ data: await readAuditNotices(auth.tenantId) }, { headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}
