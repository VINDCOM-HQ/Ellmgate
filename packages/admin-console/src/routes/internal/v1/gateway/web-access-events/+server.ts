import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import { WebAccessEventBatch, partitionWebAccessEvents, recordWebAccessEvents } from "#lib/server/web-access-events.ts"
import { reportIngestNotRecorded } from "#lib/server/internal-ingest-loss.ts"
import { logger } from "#lib/server/server-logger.ts"
import { answerInternalIngest, readInternalIngest } from "#lib/server/internal-ingest.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)

    const ingest = await readInternalIngest(request, WebAccessEventBatch)
    const tenantId = await gatewayDeploymentTenantId()
    return await answerInternalIngest("gateway.webAccessEvents", ingest, async (batch) => {
      const { accepted, rejected } = partitionWebAccessEvents(batch.events)
      const recorded = await recordWebAccessEvents(tenantId, accepted)
      if (rejected.length > 0) {
        logger.warn("web access events rejected", { rejected: rejected.length, accepted: recorded })
      }
      return {
        accepted: recorded,
        rejected: rejected.map((entry) => ({
          index: entry.index,
          issues: entry.issues.map(({ path, message }) => ({ path, message })),
        })),
      }
    })
  } catch (e) {
    reportIngestNotRecorded("web access events not recorded", "gateway.webAccessEvents", e)
    return withNoStore(handleError(e))
  }
}
