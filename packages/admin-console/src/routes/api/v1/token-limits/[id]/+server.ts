import { z } from "zod"
import { eq, and, inArray } from "drizzle-orm"
import { db } from "#db"
import { tokenLimitTable } from "#schema"
import { requireRole } from "#lib/server/auth.ts"
import { requireAnyPermission, resolveAllowedDepartmentIds } from "#lib/server/department-auth.ts"
import { USAGE_VIEW_PERMISSIONS } from "#lib/access-permissions.ts"
import { auditLog } from "#lib/server/audit.ts"
import { parseBody, handleError, ApiError } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import {
  UpdateTokenLimitBody,
  assertTokenLimitTargetsExist,
  normaliseTokenLimit,
  tokenLimitAuditSnapshot,
  withUniqueLimitName,
} from "#lib/server/token-limit-input.ts"
import type { RequestHandler } from "./$types"

const LimitId = z.string().uuid()

function parseLimitId(raw: string | undefined): string {
  const parsed = LimitId.safeParse(raw)
  if (!parsed.success) throw new ApiError(404, "Token limit not found")
  return parsed.data
}

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAnyPermission(request, USAGE_VIEW_PERMISSIONS)
    const id = parseLimitId(params.id)
    const departments = await resolveAllowedDepartmentIds(auth)
    const conditions = [eq(tokenLimitTable.id, id), eq(tokenLimitTable.tenantId, auth.tenantId)]
    if (departments !== null) {
      conditions.push(eq(tokenLimitTable.target, "department"), inArray(tokenLimitTable.departmentId, departments))
    }
    const [limit] = await db()
      .select()
      .from(tokenLimitTable)
      .where(and(...conditions))
      .limit(1)
    if (!limit) throw new ApiError(404, "Token limit not found")
    return Response.json({ data: limit })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_usage")
    const id = parseLimitId(params.id)
    const body = await parseBody(request, UpdateTokenLimitBody)

    const [existing] = await db()
      .select()
      .from(tokenLimitTable)
      .where(and(eq(tokenLimitTable.id, id), eq(tokenLimitTable.tenantId, auth.tenantId)))
      .limit(1)
    if (!existing) throw new ApiError(404, "Token limit not found")

    const limit = normaliseTokenLimit(body, existing)
    await assertTokenLimitTargetsExist(auth.tenantId, limit)

    const [updated] = await withUniqueLimitName(async () =>
      db()
        .update(tokenLimitTable)
        .set(limit)
        .where(and(eq(tokenLimitTable.id, id), eq(tokenLimitTable.tenantId, auth.tenantId)))
        .returning(),
    )

    if (!updated) throw new ApiError(404, "Token limit not found")

    await auditLog(auth, request, 200, {
      resource: "token_limit",
      resourceId: id,
      details: { before: tokenLimitAuditSnapshot(existing), after: tokenLimitAuditSnapshot(limit) },
    })
    ConfigPublisher.publishConfigChanged(auth.tenantId, "token-limits")
    return Response.json({ data: updated })
  } catch (e) {
    return handleError(e)
  }
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_usage")
    const id = parseLimitId(params.id)

    const [deleted] = await db()
      .delete(tokenLimitTable)
      .where(and(eq(tokenLimitTable.id, id), eq(tokenLimitTable.tenantId, auth.tenantId)))
      .returning()

    if (!deleted) throw new ApiError(404, "Token limit not found")

    await auditLog(auth, request, 204, {
      resource: "token_limit",
      resourceId: id,
      details: { before: tokenLimitAuditSnapshot(deleted), after: null },
    })
    ConfigPublisher.publishConfigChanged(auth.tenantId, "token-limits")
    return new Response(null, { status: 204 })
  } catch (e) {
    return handleError(e)
  }
}
