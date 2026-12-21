import { nowMs } from "@vindcom/admin-console-core/clock"
import { z } from "zod"
import { parseBody, handleError, ApiError, apiErrorResponse } from "#lib/server/api-utils.ts"
import { LocalAdmin } from "#lib/server/local-admin.ts"
import { LocalAuth } from "#lib/server/local-auth.ts"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"
import { establishBrowserSession } from "#lib/server/session-cookies.ts"
import { FIRST_RUN_SETUP_UNAVAILABLE, firstRunSetupOpen } from "#lib/server/first-run-setup.ts"
import { auditAuthEvent } from "#lib/server/auth.ts"
import { FirstRunSetupCode } from "#lib/server/first-run-setup-code.ts"
import { consumeSetupAttempt } from "#lib/server/rate-limiters.ts"
import { generateRecoveryKeyOnce } from "#lib/server/disaster-recovery/recovery-key-store.ts"
import { logger } from "#lib/server/server-logger.ts"
import type { DeploymentRecovery } from "@vindcom/platform-core/security/deployment-recovery"
import { BrowserSessionPaths } from "#lib/browser-session-paths.ts"
import type { RequestHandler } from "./$types"
import { requestClientAddress } from "#lib/server/client-address.ts"

const setupSchema = z.strictObject({
  email: z.string().min(3).max(320),
  password: LocalAuth.newPasswordSchema,
  setupCode: z.string().max(256).optional(),
})

const SETUP_PATH = BrowserSessionPaths.SETUP
const INVALID_SETUP_CODE = "Invalid setup code."
const TOO_MANY_ATTEMPTS = "Too many attempts. Try again later."

function refusal(status: number, error: string): Response {
  return apiErrorResponse({ status: status, message: error }, { "Cache-Control": "no-store" })
}

type SetupRecovery = { readonly recovery: DeploymentRecovery.Sheet | null; readonly recoveryPending: boolean }

async function provisionRecoveryKey(tenantId: string, actorId: string): Promise<SetupRecovery> {
  try {
    const result = await generateRecoveryKeyOnce({ tenantId, source: "setup", actorId })
    return { recovery: result.created ? result.sheet : null, recoveryPending: false }
  } catch (error) {
    logger.error("first-run recovery key generation failed", { error })
    return { recovery: null, recoveryPending: true }
  }
}

export const GET: RequestHandler = async () => {
  const open = await firstRunSetupOpen()
  return Response.json({ data: { available: open, completed: !open } }, { headers: { "Cache-Control": "no-store" } })
}

export const POST: RequestHandler = async ({ request, cookies }) => {
  try {
    if (!(await firstRunSetupOpen())) {
      throw new ApiError(403, FIRST_RUN_SETUP_UNAVAILABLE)
    }

    const clientIp = requestClientAddress(request)
    if (!(await consumeSetupAttempt({ ip: clientIp }))) {
      await auditAuthEvent("auth_failure", { reason: "setup_rate_limited", ip: clientIp, path: SETUP_PATH })
      return refusal(429, TOO_MANY_ATTEMPTS)
    }

    const body = await parseBody(request, setupSchema)
    if (!FirstRunSetupCode.matches(body.setupCode)) {
      await auditAuthEvent("auth_failure", { reason: "setup_code_invalid", ip: clientIp, path: SETUP_PATH })
      return refusal(401, INVALID_SETUP_CODE)
    }

    const identity = await LocalAdmin.createOwner({ email: body.email, password: body.password })
    FirstRunSetupCode.invalidate()

    await establishBrowserSession({
      cookies,
      tenantId: identity.tenantId,
      userId: identity.userId,
      email: identity.email,
      displayName: identity.displayName,
      groups: ReservedGroups.forSubject({ isOwner: identity.isOwner, externalGroups: [] }),
      directoryId: "local",
      idpType: "local",
      idpToken: null,
      idpTokenExp: Math.floor(nowMs() / 1000) + 8 * 60 * 60,
      refreshToken: null,
      clientIp,
      credentialVersion: identity.credentialVersion,
    })

    await auditAuthEvent("login", {
      tenantId: identity.tenantId,
      userId: identity.userId,
      subjectSpace: "idp",
      email: identity.email,
      ip: clientIp,
      reason: "first_run_setup",
      path: SETUP_PATH,
    })

    const recovery = await provisionRecoveryKey(identity.tenantId, identity.userUuid)
    return Response.json({ data: recovery }, { headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}
