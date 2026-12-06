import { nowMs } from "@vindcom/admin-console-core/clock"
import type { AuthContext } from "#lib/server/auth.ts"
import { ApiError } from "#lib/server/api-utils.ts"
import { LocalAdmin } from "#lib/server/local-admin.ts"
import { appSignInAttempt } from "#lib/server/rate-limiters.ts"
import { logger } from "#lib/server/server-logger.ts"
import type { AdminActor } from "#lib/server/enrollment/admin-actor.ts"
import {
  evaluateOwnerStepUp,
  sessionAuthTime,
  sessionCreatedAtSeconds,
  type StepUpWording,
} from "#lib/server/enrollment/step-up.ts"

export async function requireOwnerStepUp(
  auth: AuthContext,
  actor: AdminActor,
  password: string | undefined,
  clientAddress: string,
  wording: StepUpWording,
): Promise<void> {
  const local = actor.authSource === "local"
  const verdict = local && password ? await appSignInAttempt({ ip: clientAddress, username: auth.userId }) : null
  if (verdict !== null && !verdict.allowed) {
    throw new ApiError(429, "Too many re-authentication attempts. Wait a few minutes and try again.", "rate_limited", {
      retryAfterSeconds: verdict.retryAfterSeconds,
    })
  }
  const passwordValid =
    local && password && actor.userUuid
      ? await LocalAdmin.verifyCurrentPassword({ userUuid: actor.userUuid, password })
      : false
  const refusal = evaluateOwnerStepUp(
    {
      isOwner: actor.isOwner,
      hasSession: auth.session !== null,
      authSource: actor.authSource ?? "unknown",
      passwordProvided: Boolean(password),
      passwordValid,
      authTimeSeconds: sessionAuthTime(auth.session?.idpToken),
      sessionCreatedAtSeconds: sessionCreatedAtSeconds(auth.session),
      nowSeconds: Math.floor(nowMs() / 1000),
    },
    wording,
  )
  if (refusal) {
    logger.warn("owner step-up refused", { code: refusal.code })
    throw new ApiError(refusal.status, refusal.message, refusal.code)
  }
}
