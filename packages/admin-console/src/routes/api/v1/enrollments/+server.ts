import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, desc, eq, ne } from "drizzle-orm"
import { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import { db } from "#db"
import { enrollmentTokenTable } from "#schema"
import { requireRole, validateCsrf } from "#lib/server/auth.ts"
import { z } from "zod"
import { Page } from "@vindcom/platform-core/http/page"
import { ApiError, createdResponse, handleError, parseBody, parseInput } from "#lib/server/api-utils.ts"
import { paginate, pageResponse } from "#lib/server/paginate.ts"
import { resolveActorUserId } from "#lib/server/actor-user.ts"
import { auditLog } from "#lib/server/audit.ts"
import { canonicalConsoleUrl } from "#lib/server/enrollment/console-origin.ts"
import { createEnrollmentToken, toTokenInfo } from "#lib/server/enrollment/token-service.ts"
import { deviceCountsByToken } from "#lib/server/enrollment/token-lifecycle.ts"
import { NO_STORE } from "#lib/server/enrollment/http.ts"
import type { RequestHandler } from "./$types"
import { createdOnce } from "#lib/server/created-once.ts"

const ListQuery = z.strictObject(Page.queryShape({ defaultLimit: 100, maxLimit: 500 }))

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireRole(request, ["manage_devices", "view_configuration"])
    const page = parseInput(ListQuery, Object.fromEntries(url.searchParams))
    const rows = await db()
      .select()
      .from(enrollmentTokenTable)
      .where(and(eq(enrollmentTokenTable.tenantId, auth.tenantId), ne(enrollmentTokenTable.tokenClass, "bot_replica")))
      .orderBy(desc(enrollmentTokenTable.createdAt))
    const listed = paginate(rows, page, {
      kind: "enrollment-tokens",
      key: (row) => [-row.createdAt.getTime(), row.id],
    })
    const devices = await deviceCountsByToken(
      auth.tenantId,
      listed.data.map((row) => row.id),
    )
    const data = listed.data.map((row) => toTokenInfo(row, devices.get(row.id) ?? 0))
    return pageResponse({ data, nextCursor: listed.nextCursor }, NO_STORE)
  } catch (e) {
    return handleError(e)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_devices")
    if (auth.session) validateCsrf(request, auth.session)
    const body = await parseBody(request, EnrollmentToken.Create)
    return await createdOnce(
      "enrollments",
      request,
      auth,
      body,
      async () => {
        const createdBy = await resolveActorUserId(auth)
        if (!createdBy) {
          throw new ApiError(409, "your administrator account is not provisioned in this tenant")
        }
        const consoleUrl = canonicalConsoleUrl()
        if (!consoleUrl) {
          throw new ApiError(503, "ADMIN_CONSOLE_URL is not configured or is not a valid console address")
        }

        const created = await createEnrollmentToken({
          tenantId: auth.tenantId,
          createdBy,
          createdByEmail: auth.email || null,
          request: body,
          consoleUrl,
          now: new Date(nowMs()),
        })

        await auditLog(auth, request, 201, {
          action: "enrollment_token_create",
          resource: "enrollment_token",
          resourceId: created.row.id,
          details: {
            tokenClass: created.row.tokenClass,
            maxActivations: created.row.maxActivations,
            hourlyCap: created.row.hourlyCap,
            expiresAt: created.row.expiresAt?.toISOString() ?? null,
            makRequirement: created.row.makRequirement,
          },
        })

        const data: EnrollmentToken.Created = {
          ...toTokenInfo(created.row, 0),
          token: created.token,
          enrollmentLink: created.enrollmentLink,
        }
        return createdResponse(request, data.id, { data }, NO_STORE)
      },
      { secretFields: ["token", "enrollmentLink"] },
    )
  } catch (e) {
    return handleError(e)
  }
}
