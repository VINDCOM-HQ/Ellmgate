import { nowMs } from "@vindcom/admin-console-core/clock"
import { z } from "zod"
import { requireRole, type AuthContext } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { ApiError, handleError, parseBody, parseInput } from "#lib/server/api-utils.ts"
import { CredentialEpoch } from "#lib/server/credential-epoch.ts"
import { trustedClientAddress } from "#lib/server/enrollment/rate-limits.ts"
import { resetUserPassword, type PasswordResetOutcome } from "#lib/server/user-password-reset.ts"
import type { RequestHandler } from "./$types"

const AUDIT_ACTION = "user.password_reset"

const userIdSchema = z.string().uuid()

const resetSchema = z
  .object({
    adminPassword: z.string().min(1).max(1024),
  })
  .strict()

function refusalOf(error: unknown): { readonly status: number; readonly code: string } {
  if (error instanceof ApiError && error.status !== 500) return { status: error.status, code: error.code ?? "refused" }
  return { status: 500, code: "internal_error" }
}

async function auditRefusal(auth: AuthContext, request: Request, resourceId: string, error: unknown): Promise<void> {
  const refusal = refusalOf(error)
  await recordConsoleChange(auth, request, refusal.status, {
    action: AUDIT_ACTION,
    resource: "user",
    resourceId,
    fields: [],
    details: { outcome: "denied", status: refusal.status, code: refusal.code },
  })
}

function revocationFlags(outcome: PasswordResetOutcome) {
  return {
    ...(outcome.revoked.sessionsRevoked === null ? { sessionRevocationFailed: true } : {}),
    ...(outcome.revoked.refreshTokensRevoked === null ? { refreshTokenRevocationFailed: true } : {}),
  }
}

async function performReset(auth: AuthContext, request: Request, rawId: string | undefined): Promise<Response> {
  const userId = parseInput(userIdSchema, rawId)
  const body = await parseBody(request, resetSchema)
  const outcome = await resetUserPassword({
    auth,
    targetUserId: userId,
    adminPassword: body.adminPassword,
    clientAddress: trustedClientAddress(request),
    now: new Date(nowMs()),
  })
  await recordConsoleChange(auth, request, 200, {
    action: AUDIT_ACTION,
    resource: "user",
    resourceId: outcome.userId,
    fields: ["password", "mustChangePassword"],
    details: {
      generated: true,
      mustChangePassword: true,
      temporaryPasswordExpiresAt: outcome.expiresAt.toISOString(),
      ...CredentialEpoch.revocationAuditDetails(outcome.revoked, outcome.credentials),
    },
  })
  return Response.json(
    {
      data: {
        id: outcome.userId,
        temporaryPassword: outcome.temporaryPassword,
        expiresAt: outcome.expiresAt.toISOString(),
        ...revocationFlags(outcome),
      },
    },
    { headers: { "cache-control": "no-store" } },
  )
}

export const POST: RequestHandler = async ({ request, params }) => {
  let auth: AuthContext
  try {
    auth = await requireRole(request, "manage_users")
  } catch (e) {
    return handleError(e)
  }
  try {
    return await performReset(auth, request, params.id)
  } catch (e) {
    await auditRefusal(auth, request, params.id ?? "", e)
    return handleError(e)
  }
}
