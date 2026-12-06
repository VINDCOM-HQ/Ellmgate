import { GatewayDeviceRefusals } from "@vindcom/platform-core/schemas/gateway-device-refusals"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { resolveConfiguredIntegrationTenantId } from "#lib/server/integration-access-key.ts"
import { recordGatewayDeviceRefusals } from "#lib/server/enrollment/gateway-device-refusals.ts"
import { rateLimitedResponse } from "#lib/server/enrollment/http.ts"
import { allowEnrollmentRequest, trustedClientAddress } from "#lib/server/enrollment/rate-limits.ts"
import { answerInternalIngest, readInternalIngest } from "#lib/server/internal-ingest.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)
    if (!(await allowEnrollmentRequest("gateway-refusals", { address: trustedClientAddress(request), global: true }))) {
      return rateLimitedResponse()
    }
    const ingest = await readInternalIngest(request, GatewayDeviceRefusals.Batch, GatewayDeviceRefusals.MAX_BODY_BYTES)
    const tenantId = await resolveConfiguredIntegrationTenantId()
    return await answerInternalIngest("gateway.deviceRefusals", ingest, async (batch) => {
      const accepted = await recordGatewayDeviceRefusals(tenantId, batch.events)
      return { accepted, rejected: batch.events.length - accepted }
    })
  } catch (e) {
    return handleError(e)
  }
}
