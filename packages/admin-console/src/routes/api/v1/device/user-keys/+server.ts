import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import type { AuthContext } from "#lib/server/auth.ts"
import { requireDeviceAuth } from "#lib/server/device-route-auth.ts"
import { ApiError, handleError } from "#lib/server/api-utils.ts"
import { findAgentCallerUser } from "#lib/server/agent-caller.ts"
import { ACCOUNT_SUSPENDED_CODE, accountSuspendedError, isSuspended } from "#lib/server/account-suspension.ts"
import { logger } from "#lib/server/server-logger.ts"
import { presentedBearer } from "#lib/server/bearer.ts"
import { registerUserKey, type RegisterOutcome } from "#lib/server/enrollment/user-key-register-service.ts"
import { registerDeps } from "#lib/server/enrollment/user-key-deps.ts"
import { recordUserKeyFailure } from "#lib/server/enrollment/user-key-failure-audit.ts"
import { allowEnrollmentRequest, trustedClientAddress } from "#lib/server/enrollment/rate-limits.ts"
import { readStrictJson } from "#lib/server/enrollment/request-body.ts"
import { invalidRequestResponse, rateLimitedResponse, UNREADABLE_BODY } from "#lib/server/enrollment/http.ts"
import { issuesOf } from "@vindcom/platform-core/http/api-error"
import {
  fixedErrorResponse,
  signedJsonResponse,
  signedRevocationResponse,
} from "#lib/server/enrollment/user-key-http.ts"
import type { RequestHandler } from "./$types"

type Refusal = Extract<RegisterOutcome, { kind: "refused" }>

function codeFor(outcome: Refusal): string {
  if (outcome.reason === "suspended") return ACCOUNT_SUSPENDED_CODE
  if (outcome.status === 403) return UserKeyProtocol.USER_KEY_BLOCKED
  if (outcome.status === 409) return UserKeyProtocol.USER_KEY_CAP_REACHED
  if (outcome.status === 503) return UserKeyProtocol.USER_KEY_UNAVAILABLE
  return UserKeyProtocol.USER_KEY_FAILED
}

async function authenticate(request: Request): Promise<{ auth: AuthContext; bearer: string } | Response> {
  const bearer = presentedBearer(request)
  if (!bearer) return fixedErrorResponse(401, "authentication_failed")
  try {
    return { auth: await requireDeviceAuth(request), bearer }
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      logger.warn("user key registration bearer refused", { event: "user_key", outcome: "bearer_refused" })
      return fixedErrorResponse(401, "authentication_failed")
    }
    throw error
  }
}

async function refuse(outcome: Refusal, auth: AuthContext, clientAddress: string): Promise<Response> {
  if (outcome.reason === "rate_limited") return rateLimitedResponse()
  const context = { reason: outcome.reason, enrollmentId: outcome.activationId, keyThumbprint: outcome.keyThumbprint }
  if (outcome.status === 503) logger.error("user key registration unavailable", context)
  else logger.warn("user key registration refused", context)
  await recordUserKeyFailure({
    tenantId: auth.tenantId,
    activationId: outcome.activationTenantId === auth.tenantId ? outcome.activationId : null,
    reason: outcome.reason,
    keyThumbprint: outcome.keyThumbprint,
    clientAddress,
  })
  return fixedErrorResponse(outcome.status, codeFor(outcome))
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const clientAddress = trustedClientAddress(request)
    if (!(await allowEnrollmentRequest("user-key", { address: clientAddress, global: true }))) {
      return rateLimitedResponse()
    }
    const raw = await readStrictJson(request, UserKeyProtocol.MAX_REGISTER_BYTES)
    const parsed = raw.ok ? UserKeyProtocol.RegisterRequest.safeParse(raw.value) : null
    if (!parsed) return invalidRequestResponse(UNREADABLE_BODY)
    if (!parsed.success) return invalidRequestResponse(issuesOf(parsed.error))

    const authenticated = await authenticate(request)
    if (authenticated instanceof Response) return authenticated
    const { auth, bearer } = authenticated
    const user = await findAgentCallerUser(auth.tenantId, auth.userId, auth.subjectSpace)
    if (user && isSuspended(user)) throw accountSuspendedError()

    const outcome = await registerUserKey(registerDeps(), parsed.data, {
      tenantId: auth.tenantId,
      subject: auth.userId,
      user: user ? { kind: "existing", id: user.id } : { kind: "provision", subject: auth.userId, email: auth.email },
      bearer,
      clientAddress,
    })
    switch (outcome.kind) {
      case "refused":
        return refuse(outcome, auth, clientAddress)
      case "revoked":
        logger.warn("user key registration for a revoked machine", { enrollmentId: outcome.activationId })
        return signedRevocationResponse(outcome.rawBody, outcome.signature)
      case "registered":
        logger.info("user key registered", {
          enrollmentId: outcome.activationId,
          userKeyId: outcome.userKeyId,
          binding: outcome.binding,
        })
        return signedJsonResponse(outcome.rawBody, outcome.signature)
    }
  } catch (e) {
    return handleError(e)
  }
}
