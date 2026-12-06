import { GatewayRecordsApi } from "@vindcom/platform-core/internal-api/gateway-records"
import { License } from "@vindcom/platform-core/schemas/license"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { getEffectiveLicenseContext, requireLicenseFeature } from "#lib/server/license-features.ts"
import { loadSecurityPolicies } from "#lib/server/enterprise/loaders/security-policies.ts"
import { auditLogCanaryTrip } from "#lib/server/audit.ts"
import { reportIngestNotRecorded } from "#lib/server/internal-ingest-loss.ts"
import { logger } from "#lib/server/server-logger.ts"
import { answerInternalIngest, readInternalIngest } from "#lib/server/internal-ingest.ts"
import { createCanaryWebhookSealer } from "#lib/server/enterprise/hosts/canary-webhook-sealer.ts"
import { createCanaryMailHost } from "#lib/server/enterprise/hosts/canary-mail-host.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)
    const policies = await loadSecurityPolicies()
    const ingest = await readInternalIngest(request, GatewayRecordsApi.CanaryTrip)
    const tenantId = await gatewayDeploymentTenantId()
    await requireLicenseFeature(tenantId, "basicSecretScanning")

    return await answerInternalIngest("gateway.canaryTrips", ingest, async (body) => {
      const trip = {
        tenantId,
        surface: body.surface,
        action: body.action,
        digests: body.digests,
        matchCount: body.matchCount,
        actorId: body.actorId ?? null,
        integrationKeyId: body.integrationKeyId ?? null,
        requestId: body.requestId ?? null,
        sessionId: body.sessionId ?? null,
      }
      const outcome = await policies.recordCanaryTrip(trip)
      logger.warn("canary token tripped")
      await auditLogCanaryTrip({
        tenantId,
        actorId: trip.actorId,
        surface: trip.surface,
        action: trip.action,
        matchCount: trip.matchCount,
        tokens: outcome.matched,
        requestId: trip.requestId,
        sessionId: trip.sessionId,
      })
      await policies
        .notifyCanaryTrip(
          {
            tenantId,
            surface: trip.surface,
            action: trip.action,
            matchCount: trip.matchCount,
            tokens: outcome.matched,
            requestId: trip.requestId,
            sessionId: trip.sessionId,
          },
          {
            sealer: createCanaryWebhookSealer(),
            mail: createCanaryMailHost(),
            reportFailure: (message, error) => logger.error(message, { error }),
          },
        )
        .catch((error: unknown) => logger.error("canary trip notifications could not start", { error }))
      const { features } = await getEffectiveLicenseContext(tenantId)
      if (License.hasFeature(features, "dataProtection")) {
        await policies.recordDlpEvent({
          tenantId,
          surface: trip.surface,
          category: "canary_token",
          action: trip.action === "block" ? "block" : "observe",
          matchCount: trip.matchCount,
          actorId: trip.actorId,
          integrationKeyId: trip.integrationKeyId,
          requestId: trip.requestId,
          sessionId: trip.sessionId,
          matchedKinds: [...new Set(outcome.matched.map((token) => token.kind))],
        })
      }
      return { accepted: 1, matched: outcome.matched.length }
    })
  } catch (e) {
    reportIngestNotRecorded("canary trip not recorded", "gateway.canaryTrips", e)
    return handleError(e)
  }
}
