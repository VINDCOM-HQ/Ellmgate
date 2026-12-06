import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import { handleError } from "#lib/server/api-utils.ts"
import { logger } from "#lib/server/server-logger.ts"
import { attestMachine } from "#lib/server/enrollment/machine-attestation-service.ts"
import { attestDeps } from "#lib/server/enrollment/attestation-deps.ts"
import { allowEnrollmentRequest, trustedClientAddress } from "#lib/server/enrollment/rate-limits.ts"
import { readStrictJson } from "#lib/server/enrollment/request-body.ts"
import { invalidRequestResponse, rateLimitedResponse, UNREADABLE_BODY } from "#lib/server/enrollment/http.ts"
import { issuesOf } from "@vindcom/platform-core/http/api-error"
import { fixedErrorResponse, signedJsonResponse } from "#lib/server/enrollment/user-key-http.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request }) => {
  try {
    const clientAddress = trustedClientAddress(request)
    if (!(await allowEnrollmentRequest("attest", { address: clientAddress, global: true }))) {
      return rateLimitedResponse()
    }
    const raw = await readStrictJson(request, UserKeyProtocol.MAX_MACHINE_ATTESTATION_BYTES)
    const parsed = raw.ok ? UserKeyProtocol.MachineAttestationRequest.safeParse(raw.value) : null
    if (!parsed) return invalidRequestResponse(UNREADABLE_BODY)
    if (!parsed.success) return invalidRequestResponse(issuesOf(parsed.error))

    const outcome = await attestMachine(attestDeps(), request.headers, parsed.data, clientAddress)
    switch (outcome.kind) {
      case "respond":
        return outcome.response
      case "refused":
        if (outcome.status === 429) return rateLimitedResponse()
        logger.warn("machine attestation refused", {
          reason: outcome.reason,
          ...(outcome.detail ? { detail: outcome.detail } : {}),
          clientAddress,
        })
        return fixedErrorResponse(outcome.status, outcome.code)
      case "attested":
        logger.info("machine attestation key registered", {
          enrollmentId: outcome.activationId,
          makThumbprint: outcome.makThumbprint,
          replaced: outcome.replaced,
        })
        return signedJsonResponse(outcome.rawBody, outcome.signature)
    }
  } catch (e) {
    return handleError(e)
  }
}
