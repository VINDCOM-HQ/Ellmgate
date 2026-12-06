import { and, eq, inArray } from "drizzle-orm"
import { db } from "#db"
import { tokenLimitTable } from "#schema"
import { requireRole } from "#lib/server/auth.ts"
import { requireAnyPermission, resolveAllowedDepartmentIds } from "#lib/server/department-auth.ts"
import { USAGE_VIEW_PERMISSIONS } from "#lib/access-permissions.ts"
import { auditLog } from "#lib/server/audit.ts"
import { createdResponse, handleError, parseBody } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import {
  CreateTokenLimitBody,
  assertTokenLimitTargetsExist,
  normaliseTokenLimit,
  tokenLimitAuditSnapshot,
  withUniqueLimitName,
} from "#lib/server/token-limit-input.ts"
import type { RequestHandler } from "./$types"
import { createdOnce } from "#lib/server/created-once.ts"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAnyPermission(request, USAGE_VIEW_PERMISSIONS)
    const departments = await resolveAllowedDepartmentIds(auth)
    const conditions = [eq(tokenLimitTable.tenantId, auth.tenantId)]
    if (departments !== null) {
      conditions.push(eq(tokenLimitTable.target, "department"), inArray(tokenLimitTable.departmentId, departments))
    }
    const limits = await db()
      .select()
      .from(tokenLimitTable)
      .where(and(...conditions))

    return Response.json({ data: limits })
  } catch (e) {
    return handleError(e)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_usage")
    const body = await parseBody(request, CreateTokenLimitBody)
    return await createdOnce("token-limits", request, auth, body, async () => {
      const limit = normaliseTokenLimit(body, null)
      await assertTokenLimitTargetsExist(auth.tenantId, limit)

      const [created] = await withUniqueLimitName(async () =>
        db()
          .insert(tokenLimitTable)
          .values({ tenantId: auth.tenantId, ...limit })
          .returning(),
      )

      await auditLog(auth, request, 201, {
        resource: "token_limit",
        resourceId: created?.id,
        details: { before: null, after: tokenLimitAuditSnapshot(limit) },
      })
      ConfigPublisher.publishConfigChanged(auth.tenantId, "token-limits")
      return createdResponse(request, created.id, { data: created })
    })
  } catch (e) {
    return handleError(e)
  }
}
