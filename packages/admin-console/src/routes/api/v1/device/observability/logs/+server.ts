import { requireDeviceCaller, withEnrollmentHeaders } from "#lib/server/device-caller.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { assertDeploymentTenant } from "#lib/server/gateway-tenant.ts"
import { requireOperationalTelemetry } from "#lib/server/enterprise/loaders/operational-telemetry.ts"
import { operationalLogIngestHost } from "#lib/server/operational-log-ingest-host.ts"
import { consumeAgentLogAllowance } from "#lib/server/operational-log-limits.ts"
import { ingestLogBatch, logIngestErrorResponse, readLogBatch } from "#lib/server/operational-log-http.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request }) => {
  try {
    const caller = await requireDeviceCaller(request, "logs")
    if (caller.kind === "respond") return caller.response
    const { auth, enrollment } = caller
    const tenantId = await assertDeploymentTenant(auth.tenantId)
    await requireLicenseFeature(tenantId, "siemExport")
    const telemetry = await requireOperationalTelemetry()
    await consumeAgentLogAllowance(tenantId, auth.userId)
    const logBatch = await readLogBatch(request)
    const response = await ingestLogBatch(`agent:${tenantId}:${auth.userId}`, logBatch, (batch) =>
      telemetry.logs.ingestAgentLogs(
        operationalLogIngestHost,
        { tenantId, userId: auth.userId, subjectSpace: auth.subjectSpace },
        batch,
      ),
    )
    return withEnrollmentHeaders(response, enrollment)
  } catch (error) {
    return logIngestErrorResponse(error)
  }
}
