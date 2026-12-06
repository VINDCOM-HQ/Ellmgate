import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { sandboxPolicyTable } from "#schema"
import { requireRole } from "#lib/server/auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { parseBody, handleError, ApiError, apiErrorResponse } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { updateSandboxPolicySchema } from "#lib/server/sandbox-policy-validation.ts"
import type { RequestHandler } from "./$types"
import { logger } from "#lib/server/server-logger.ts"
import { validationError } from "@vindcom/platform-core/http/api-error"

const PG_UNIQUE_VIOLATION = "23505"
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isUniqueViolation(e: unknown): boolean {
  let current: unknown = e
  while (current && typeof current === "object") {
    const code = (current as Record<string, unknown>).code
    if (typeof code === "string" && code === PG_UNIQUE_VIOLATION) return true
    current = (current as Record<string, unknown>).cause
  }
  return false
}

function assertValidId(id: string | undefined): string {
  if (!id || !UUID_RE.test(id)) {
    throw new ApiError(404, "Sandbox policy not found")
  }
  return id.toLowerCase()
}

function publish(tenantId: string): void {
  void Promise.resolve(ConfigPublisher.publishConfigChanged(tenantId, "sandbox_policy")).catch((err) =>
    logger.error("sandbox policy config publish failed", { error: err }),
  )
}

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, ["manage_security", "view_configuration"])
    const id = assertValidId(params.id)
    const [policy] = await db()
      .select()
      .from(sandboxPolicyTable)
      .where(and(eq(sandboxPolicyTable.id, id), eq(sandboxPolicyTable.tenantId, auth.tenantId)))
      .limit(1)

    if (!policy) {
      return apiErrorResponse({ status: 404, message: "Sandbox policy not found" })
    }
    return Response.json({ data: policy }, { headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    const id = assertValidId(params.id)
    const body = await parseBody(request, updateSandboxPolicySchema)

    if (Object.keys(body).length === 0) {
      throw validationError("", "No fields to update")
    }

    const [pre] = await db()
      .select()
      .from(sandboxPolicyTable)
      .where(and(eq(sandboxPolicyTable.id, id), eq(sandboxPolicyTable.tenantId, auth.tenantId)))
      .limit(1)

    if (!pre) {
      return apiErrorResponse({ status: 404, message: "Sandbox policy not found" })
    }

    let updated
    try {
      ;[updated] = await db()
        .update(sandboxPolicyTable)
        .set(body)
        .where(and(eq(sandboxPolicyTable.id, id), eq(sandboxPolicyTable.tenantId, auth.tenantId)))
        .returning()
    } catch (updateErr) {
      if (isUniqueViolation(updateErr)) {
        throw new ApiError(409, "A sandbox policy already exists for this scope and target")
      }
      throw updateErr
    }

    if (!updated) {
      return apiErrorResponse({ status: 404, message: "Sandbox policy not found" })
    }

    await auditLog(auth, request, 200, {
      details: {
        action: "sandbox_policy.update",
        policyId: updated.id,
        before: {
          mode: pre.mode,
          allowNetwork: pre.allowNetwork,
          allowHostsCount: (pre.allowHosts ?? []).length,
          allowPathsCount: (pre.allowPaths ?? []).length,
        },
        after: {
          mode: updated.mode,
          allowNetwork: updated.allowNetwork,
          allowHostsCount: (updated.allowHosts ?? []).length,
          allowPathsCount: (updated.allowPaths ?? []).length,
        },
      },
    })
    publish(auth.tenantId)
    return Response.json({ data: updated })
  } catch (e) {
    return handleError(e)
  }
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    const id = assertValidId(params.id)

    const [deleted] = await db()
      .delete(sandboxPolicyTable)
      .where(and(eq(sandboxPolicyTable.id, id), eq(sandboxPolicyTable.tenantId, auth.tenantId)))
      .returning()

    if (!deleted) {
      return apiErrorResponse({ status: 404, message: "Sandbox policy not found" })
    }

    await auditLog(auth, request, 204, {
      details: {
        action: "sandbox_policy.delete",
        policyId: deleted.id,
        scope: deleted.scope,
        scopeId: deleted.scopeId,
        mode: deleted.mode,
      },
    })
    publish(auth.tenantId)
    return new Response(null, { status: 204 })
  } catch (e) {
    return handleError(e)
  }
}
