import { ObservabilityIngestBatchSchema } from "@vindcom/platform-core/schemas/observability-log"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { requireDeploymentLicenseFeature } from "#lib/server/edition-gates.ts"
import { requireOperationalTelemetry } from "#lib/server/enterprise/loaders/operational-telemetry.ts"
import { answerInternalIngest, readInternalIngest } from "#lib/server/internal-ingest.ts"
import { operationalLogIngestHost } from "#lib/server/operational-log-ingest-host.ts"
import { MAX_LOG_BATCH_BYTES, logIngestErrorResponse } from "#lib/server/operational-log-http.ts"
import { consumeGatewayLogAllowance } from "#lib/server/operational-log-limits.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)
    await requireDeploymentLicenseFeature("siemExport")
    const telemetry = await requireOperationalTelemetry()
    await consumeGatewayLogAllowance()
    const ingest = await readInternalIngest(request, ObservabilityIngestBatchSchema, MAX_LOG_BATCH_BYTES)
    return await answerInternalIngest("gateway.logs", ingest, async (batch) => ({
      accepted: await telemetry.logs.ingestGatewayLogs(operationalLogIngestHost, batch),
    }))
  } catch (error) {
    return logIngestErrorResponse(error)
  }
}
