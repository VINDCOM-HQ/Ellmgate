import { z } from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { restoreUser, suspendUser, type SuspensionChange } from "#lib/server/user-suspension.ts"
import { AdminTargetAuthority } from "#lib/server/admin-target-authority.ts"
import { ConsoleAccessHolders } from "#lib/server/console-access-holders.ts"
import type { RequestHandler } from "./$types"

const userIdSchema = z.string().uuid()

function responseBody(change: SuspensionChange) {
  return {
    data: {
      id: change.userId,
      suspendedAt: change.suspendedAt?.toISOString() ?? null,
      suspendedBy: change.suspendedBy,
    },
  }
}

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_users")
    const userId = parseInput(userIdSchema, params.id)
    const change = await ConsoleAccessHolders.serialise(auth.tenantId, async () => {
      await AdminTargetAuthority.enforce(auth, request, userId, "suspend")
      return suspendUser(auth, userId)
    })
    await auditLog(auth, request, 200, {
      action: "user.suspend",
      resource: "user",
      resourceId: change.userId,
      details: {
        before: { suspendedAt: change.previouslySuspendedAt?.toISOString() ?? null },
        after: { suspendedAt: change.suspendedAt?.toISOString() ?? null, suspendedBy: change.suspendedBy },
        sessionsRevoked: change.sessionsRevoked,
        userKeysRevoked: change.userKeysRevoked,
        credentialVersion: change.credentialVersion,
        tokensValidAfter: change.tokensValidAfter?.toISOString() ?? null,
      },
    })
    return Response.json(responseBody(change), { headers: { "cache-control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_users")
    const userId = parseInput(userIdSchema, params.id)
    const change = await ConsoleAccessHolders.serialise(auth.tenantId, async () => {
      await AdminTargetAuthority.enforce(auth, request, userId, "restore")
      return restoreUser(auth, userId)
    })
    await auditLog(auth, request, 204, {
      action: "user.restore",
      resource: "user",
      resourceId: change.userId,
      details: {
        before: { suspendedAt: change.previouslySuspendedAt?.toISOString() ?? null },
        after: { suspendedAt: null },
      },
    })
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}
