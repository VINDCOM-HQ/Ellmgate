import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { DlpEventIngest } from "#lib/server/dlp-event-input.ts"
import { loadSecurityPolicies } from "#lib/server/enterprise/loaders/security-policies.ts"
import { reportIngestNotRecorded } from "#lib/server/internal-ingest-loss.ts"
import { answerInternalIngest, readInternalIngest } from "#lib/server/internal-ingest.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)
    const policies = await loadSecurityPolicies()
    const ingest = await readInternalIngest(request, DlpEventIngest)
    const tenantId = await gatewayDeploymentTenantId()
    await requireLicenseFeature(tenantId, "dataProtection")

    return await answerInternalIngest("gateway.dlpEvent", ingest, async (body) => {
      await policies.recordDlpEvent({
        tenantId,
        surface: body.surface,
        category: body.category,
        action: body.action,
        matchCount: body.matchCount,
        actorId: body.actorId ?? null,
        integrationKeyId: body.integrationKeyId ?? null,
        requestId: body.requestId ?? null,
        sessionId: body.sessionId ?? null,
        matchedKinds: body.matchedKinds ?? [],
      })
      return { accepted: 1 }
    })
  } catch (e) {
    reportIngestNotRecorded("dlp event not recorded", "gateway.dlpEvent", e)
    return handleError(e)
  }
}
