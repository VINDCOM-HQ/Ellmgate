import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { sandboxPolicyTable } from "#schema"
import { requireRole } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { ApiError, createdResponse, handleError, parseBody } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { createSandboxPolicySchema, scopeSchema } from "#lib/server/sandbox-policy-validation.ts"
import { resolveActorUserId } from "#lib/server/sandbox-entries.ts"
import type { RequestHandler } from "./$types"
import { logger } from "#lib/server/server-logger.ts"
import { issuesValidationError } from "@vindcom/platform-core/http/api-error"
import { createdOnce } from "#lib/server/created-once.ts"

const PG_UNIQUE_VIOLATION = "23505"

function isUniqueViolation(e: unknown): boolean {
  let current: unknown = e
  while (current && typeof current === "object") {
    const code = (current as Record<string, unknown>).code
    if (typeof code === "string" && code === PG_UNIQUE_VIOLATION) return true
    current = (current as Record<string, unknown>).cause
  }
  return false
}

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireRole(request, ["manage_security", "view_configuration"])

    const scopeParam = url.searchParams.get("scope")
    const scopeFilter = scopeParam ? scopeSchema.safeParse(scopeParam) : null
    if (scopeFilter && !scopeFilter.success) {
      throw issuesValidationError(scopeFilter.error)
    }

    const whereClause = scopeFilter?.success
      ? and(eq(sandboxPolicyTable.tenantId, auth.tenantId), eq(sandboxPolicyTable.scope, scopeFilter.data))
      : eq(sandboxPolicyTable.tenantId, auth.tenantId)

    const policies = await db().select().from(sandboxPolicyTable).where(whereClause)
    return Response.json({ data: policies }, { headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    const body = await parseBody(request, createSandboxPolicySchema)
    return await createdOnce("sandbox-policies", request, auth, body, async () => {
      const actorId = await resolveActorUserId(auth)

      let policy
      try {
        ;[policy] = await db()
          .insert(sandboxPolicyTable)
          .values({
            tenantId: auth.tenantId,
            scope: body.scope,
            scopeId: body.scopeId,
            mode: body.mode,
            allowNetwork: body.allowNetwork,
            allowHosts: body.allowHosts,
            allowPaths: body.allowPaths,
            reason: body.reason ?? null,
            createdBy: actorId,
            createdByEmail: auth.email || null,
          })
          .returning()
      } catch (insertErr) {
        if (isUniqueViolation(insertErr)) {
          throw new ApiError(409, "A sandbox policy already exists for this scope and target")
        }
        throw insertErr
      }

      await recordConsoleChange(auth, request, 201, {
        resourceId: policy.id,
        before: null,
        after: policy,
        details: {
          action: "sandbox_policy.create",
          policyId: policy.id,
          scope: policy.scope,
        },
      })
      void Promise.resolve(ConfigPublisher.publishConfigChanged(auth.tenantId, "sandbox_policy")).catch((err) =>
        logger.error("sandbox policy config publish failed", { error: err }),
      )
      return createdResponse(request, policy.id, { data: policy })
    })
  } catch (e) {
    return handleError(e)
  }
}
