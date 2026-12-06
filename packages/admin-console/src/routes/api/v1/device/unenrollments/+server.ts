import { nowMs } from "@vindcom/admin-console-core/clock"
import { z } from "zod"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { handleError } from "#lib/server/api-utils.ts"
import { logger } from "#lib/server/server-logger.ts"
import { checkDeviceProof } from "#lib/server/enrollment/device-proof.ts"
import { deviceProofDeps, markUnenrolled } from "#lib/server/enrollment/activation-store.ts"
import { deviceProofFailedResponse, deviceProofUnavailableResponse } from "#lib/server/enrollment/enforcement.ts"
import { allowEnrollmentRequest, trustedClientAddress } from "#lib/server/enrollment/rate-limits.ts"
import { readBoundedJson } from "#lib/server/enrollment/request-body.ts"
import { NO_STORE, invalidRequestResponse, rateLimitedResponse, UNREADABLE_BODY } from "#lib/server/enrollment/http.ts"
import { issuesOf } from "@vindcom/platform-core/http/api-error"
import type { RequestHandler } from "./$types"

const EmptyBody = z.strictObject({})
const MAX_BODY_BYTES = 1024

export const POST: RequestHandler = async ({ request }) => {
  try {
    const clientAddress = trustedClientAddress(request)
    if (!(await allowEnrollmentRequest("unenroll", { address: clientAddress, global: true }))) {
      return rateLimitedResponse()
    }
    const raw = await readBoundedJson(request, MAX_BODY_BYTES)
    if (!raw.ok) return invalidRequestResponse(UNREADABLE_BODY)
    const empty = EmptyBody.safeParse(raw.value)
    if (!empty.success) return invalidRequestResponse(issuesOf(empty.error))
    const enrollmentId = request.headers.get(EnrollmentProtocol.HEADERS.enrollmentId) ?? ""
    if (!(await allowEnrollmentRequest("unenroll", { subject: enrollmentId.slice(0, 64) }))) {
      return rateLimitedResponse()
    }

    const outcome = await checkDeviceProof(deviceProofDeps(), request.headers, "unenroll")
    if (outcome.kind === "unavailable") return deviceProofUnavailableResponse()
    if (outcome.kind !== "verified") {
      logger.warn("unenrolment refused", {
        reason: outcome.kind === "invalid" ? outcome.reason : "absent",
        clientAddress,
      })
      return deviceProofFailedResponse()
    }

    const state =
      outcome.activation.status === "active"
        ? await markUnenrolled({ activation: outcome.activation, clientAddress, now: new Date(nowMs()) })
        : outcome.activation.status
    if (state === "unenrolled" && outcome.activation.status === "active") {
      logger.info("device unenrolled", { enrollmentId: outcome.activation.id })
    }
    const body: EnrollmentProtocol.UnenrollResponse = {
      data: { state, enrollmentId: outcome.activation.id },
    }
    return Response.json(EnrollmentProtocol.UnenrollResponse.parse(body), { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
