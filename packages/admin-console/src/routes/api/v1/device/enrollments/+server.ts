import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import { handleError } from "#lib/server/api-utils.ts"
import { logger } from "#lib/server/server-logger.ts"
import { enroll, isServerUnavailable, type EnrollOutcome } from "#lib/server/enrollment/enroll-service.ts"
import { enrollDeps } from "#lib/server/enrollment/enroll-deps.ts"
import { recordEnrollmentFailure } from "#lib/server/enrollment/enrollment-repository.ts"
import { allowEnrollmentRequest, trustedClientAddress } from "#lib/server/enrollment/rate-limits.ts"
import { readBoundedJson } from "#lib/server/enrollment/request-body.ts"
import {
  NO_STORE,
  enrollmentFailedResponse,
  enrollmentUnavailableResponse,
  invalidRequestResponse,
  UNREADABLE_BODY,
  rateLimitedResponse,
} from "#lib/server/enrollment/http.ts"
import { issuesOf } from "@vindcom/platform-core/http/api-error"
import type { RequestHandler } from "./$types"

const MAX_BODY_BYTES = 16 * 1024

async function reportFailure(outcome: Extract<EnrollOutcome, { ok: false }>, clientAddress: string): Promise<void> {
  const context = { reason: outcome.reason, tokenId: outcome.tokenId ?? null, clientAddress }
  if (isServerUnavailable(outcome.reason)) logger.error("enrolment unavailable", context)
  else logger.warn("enrolment refused", context)
  if (!outcome.tenantId || !outcome.tokenId) return
  try {
    await recordEnrollmentFailure({
      tenantId: outcome.tenantId,
      tokenId: outcome.tokenId,
      reason: outcome.reason,
      clientAddress,
    })
  } catch (error) {
    logger.error("enrolment failure audit failed", { error })
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const clientAddress = trustedClientAddress(request)
    if (!(await allowEnrollmentRequest("enroll", { address: clientAddress, global: true }))) {
      return rateLimitedResponse()
    }
    const raw = await readBoundedJson(request, MAX_BODY_BYTES)
    const parsed = raw.ok ? UserKeyProtocol.AnyEnrollRequest.safeParse(raw.value) : null
    if (!parsed) return invalidRequestResponse(UNREADABLE_BODY)
    if (!parsed.success) return invalidRequestResponse(issuesOf(parsed.error))
    if (!(await allowEnrollmentRequest("enroll", { subject: parsed.data.tokenId }))) return rateLimitedResponse()

    const outcome = await enroll(enrollDeps(), parsed.data, { clientAddress })
    if (!outcome.ok) {
      await reportFailure(outcome, clientAddress)
      return isServerUnavailable(outcome.reason) ? enrollmentUnavailableResponse() : enrollmentFailedResponse()
    }
    if (outcome.usageAlert) {
      logger.warn("enrolment token reached its usage alert threshold", {
        tokenId: outcome.tokenId,
        thresholdPercent: EnrollmentProtocol.USAGE_ALERT_PERCENT,
      })
    }
    logger.info("device enrolled", { tokenId: outcome.tokenId, enrollmentId: outcome.activationId })
    return new Response(outcome.rawBody, {
      status: 200,
      headers: {
        "content-type": "application/json",
        ...NO_STORE,
        [ConfigSignature.SIGNATURE_HEADER]: outcome.signature,
      },
    })
  } catch (e) {
    return handleError(e)
  }
}
