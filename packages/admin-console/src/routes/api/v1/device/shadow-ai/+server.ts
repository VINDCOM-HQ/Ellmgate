import { requireDeviceCaller, withEnrollmentHeaders } from "#lib/server/device-caller.ts"
import { auditLog } from "#lib/server/audit.ts"
import { ApiError, handleError } from "#lib/server/api-utils.ts"
import { parseBoundedJson, readBoundedBytes } from "#lib/server/bounded-json.ts"
import { acceptedResponse } from "#lib/server/operational-log-http.ts"
import { fingerprint, ingestOnce, readIdempotencyKey } from "#lib/server/operational-log-idempotency.ts"
import { ShadowAi } from "@vindcom/platform-core/schemas/shadow-ai"
import { getEffectiveLicenseContext, hasLicenseFeature } from "#lib/server/license-features.ts"
import { loadShadowAi } from "#lib/server/enterprise/loaders/shadow-ai.ts"
import { createShadowAiMailHost } from "#lib/server/enterprise/hosts/shadow-ai-mail-host.ts"
import { logger } from "#lib/server/server-logger.ts"
import type { RequestHandler } from "@sveltejs/kit"
import { licenseFeatureRequired } from "@vindcom/platform-core/http/license-refusal"

const MAX_REPORT_BYTES = 262_144

const LICENSE_MESSAGE = "Shadow AI Discovery requires an Enterprise licence with the Shadow AI feature"

export const POST: RequestHandler = async ({ request }) => {
  try {
    const caller = await requireDeviceCaller(request, "audit")
    if (caller.kind === "respond") return caller.response
    const { auth, user, enrollment } = caller
    const idempotencyKey = readIdempotencyKey(request)
    const bytes = await readBoundedBytes(request, MAX_REPORT_BYTES)
    const report = parseBoundedJson(bytes, ShadowAi.Report)
    const licenseCtx = await getEffectiveLicenseContext(auth.tenantId)
    if (!hasLicenseFeature(licenseCtx, "shadowAi")) throw licenseFeatureRequired(LICENSE_MESSAGE, "shadowAi")
    const shadowAi = await loadShadowAi()
    if (!user) throw new ApiError(404, "User not provisioned yet")
    const enrollmentId = enrollment.activation?.id ?? enrollment.userKey?.key.activationId ?? null
    const outcome = await ingestOnce(
      `shadow-ai:${auth.tenantId}:${auth.userId}`,
      idempotencyKey,
      await fingerprint(bytes),
      async () => {
        const notice = await shadowAi.recordReport({ tenantId: auth.tenantId, userId: user.id, enrollmentId, report })
        if (notice)
          void shadowAi
            .notifyNewFindings(notice, {
              mail: createShadowAiMailHost(),
              reportFailure: (message, error) => logger.error(message, { error }),
            })
            .catch((error: unknown) => logger.error("Shadow AI alerts could not be raised", { error }))
        return 1
      },
    )
    if (!outcome.replayed) await auditLog(auth, request, 202)
    return withEnrollmentHeaders(acceptedResponse(outcome.accepted, outcome.replayed), enrollment)
  } catch (e) {
    return handleError(e)
  }
}
