import { nowMs } from "@vindcom/admin-console-core/clock"
import { z } from "zod"
import { resolveOwner, type OwnerContext } from "#lib/server/disaster-recovery/owner.ts"
import { requireAuth, validateCsrf, type AuthContext } from "#lib/server/auth.ts"
import { ApiError, handleError, parseBody } from "#lib/server/api-utils.ts"
import { SessionStore, type SessionData } from "#lib/server/session-store.ts"
import { LocalAdmin } from "#lib/server/local-admin.ts"
import { sessionHasMfa } from "#lib/server/session-mfa.ts"
import { auditLogRlsBypass } from "#lib/server/audit.ts"
import {
  evaluateArmStepUp,
  isBreakGlassGrantActive,
  resolveBreakGlassWindowMs,
} from "#lib/server/rls-break-glass-policy.ts"
import { HouseTimestamp } from "@vindcom/platform-core/schemas/house-timestamp"
import type { RequestHandler } from "./$types"
import { requestClientAddress } from "#lib/server/client-address.ts"

const bodySchema = z.strictObject({
  password: z.string().min(1).max(512).optional(),
})

type BypassState = { active: boolean; expiresAt: string | null }

function bypassState(session: SessionData | null): BypassState {
  const until = session?.rlsBypassUntil
  if (until !== undefined && isBreakGlassGrantActive(until, nowMs())) {
    return { active: true, expiresAt: HouseTimestamp.of(until) }
  }
  return { active: false, expiresAt: null }
}

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAuth(request)
    return Response.json({ data: bypassState(auth.session) })
  } catch (e) {
    return handleError(e)
  }
}

async function ownerSession(
  request: Request,
): Promise<{ auth: AuthContext; session: SessionData; owner: OwnerContext }> {
  const auth = await requireAuth(request)
  if (!auth.session) {
    throw new ApiError(403, "RLS break-glass requires an interactive session", "forbidden")
  }
  validateCsrf(request, auth.session)
  const owner = await resolveOwner(auth)
  if (!owner || !owner.isOwner) {
    throw new ApiError(403, "Only the owner can control RLS break-glass", "forbidden")
  }
  return { auth, session: auth.session, owner }
}

export const DELETE: RequestHandler = async ({ request }) => {
  try {
    const { auth, session, owner } = await ownerSession(request)
    await SessionStore.setRlsBypass(session.id, null)
    await auditLogRlsBypass({
      tenantId: auth.tenantId,
      actorId: owner.userUuid,
      email: owner.email,
      ip: requestClientAddress(request),
      armed: false,
    })
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const { auth, session, owner } = await ownerSession(request)
    const body = await parseBody(request, bodySchema)

    const passwordValid =
      owner.authSource === "local" && body.password
        ? await LocalAdmin.verifyCurrentPassword({ userUuid: owner.userUuid, password: body.password })
        : false
    const stepUpError = evaluateArmStepUp({
      authSource: owner.authSource,
      passwordProvided: Boolean(body.password),
      passwordValid,
      hasMfa: sessionHasMfa(auth),
    })
    if (stepUpError) {
      throw new ApiError(stepUpError.status, stepUpError.message, stepUpError.code)
    }

    const until = nowMs() + resolveBreakGlassWindowMs(process.env.ADMIN_RLS_BYPASS_WINDOW_MINUTES)
    await SessionStore.setRlsBypass(session.id, until)
    await auditLogRlsBypass({
      tenantId: auth.tenantId,
      actorId: owner.userUuid,
      email: owner.email,
      ip: requestClientAddress(request),
      armed: true,
      until,
    })
    return Response.json({ data: { active: true, expiresAt: HouseTimestamp.of(until) } })
  } catch (e) {
    return handleError(e)
  }
}
