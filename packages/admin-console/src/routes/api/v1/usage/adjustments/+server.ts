import { z } from "zod"
import { Page } from "@vindcom/platform-core/http/page"
import { Department } from "@vindcom/platform-core/schemas/department"
import { requirePermission } from "#lib/server/department-auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { createdResponse, parseBody, parseInput, handleError, apiErrorResponse } from "#lib/server/api-utils.ts"
import { createUsageAdjustment, listUsageAdjustments } from "#lib/server/department-utils.ts"
import { pageResponse, paginate } from "#lib/server/paginate.ts"
import { resolveUserDbId } from "#lib/server/department-utils.ts"
import type { RequestHandler } from "./$types"
import { createdOnce } from "#lib/server/created-once.ts"

const listQuery = z.strictObject({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  ...Page.queryShape({ defaultLimit: 100, maxLimit: 500 }),
})

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requirePermission(request, "manage_departments")
    const query = parseInput(listQuery, Object.fromEntries(url.searchParams))
    const rows = await listUsageAdjustments(auth.tenantId, query.from, query.to)
    return pageResponse(
      paginate(rows, query, {
        kind: `usage-adjustments:${query.from}:${query.to}`,
        key: (row) => [-row.createdAt.getTime(), row.id],
      }),
    )
  } catch (e) {
    return handleError(e)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requirePermission(request, "manage_departments")
    const body = await parseBody(request, Department.UsageAdjustmentCreate)
    return await createdOnce("usage.adjustments", request, auth, body, async () => {
      const dbUserId = await resolveUserDbId(auth.tenantId, auth.userId)
      if (!dbUserId) {
        return apiErrorResponse({ status: 404, message: "User not found" })
      }
      const adjustment = await createUsageAdjustment(auth.tenantId, dbUserId, body)
      await recordConsoleChange(auth, request, 201, {
        resourceId: adjustment.id,
        before: null,
        after: adjustment,
        details: { resource: "usage_adjustment", action: "create", adjustmentId: adjustment.id },
      })
      return createdResponse(request, adjustment.id, { data: adjustment })
    })
  } catch (e) {
    return handleError(e)
  }
}
