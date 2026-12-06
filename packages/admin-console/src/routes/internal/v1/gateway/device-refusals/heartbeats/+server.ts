import { nowMs as clockNowMs } from "@vindcom/admin-console-core/clock"
import { GatewayDeviceHeartbeat } from "@vindcom/platform-core/schemas/gateway-device-heartbeat"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { ApiError, handleError } from "#lib/server/api-utils.ts"
import { resolveConfiguredIntegrationTenantId } from "#lib/server/integration-access-key.ts"
import {
  HEARTBEAT_INSTANCE_CAP,
  HEARTBEAT_WINDOWS_PER_INSTANCE_HOUR,
  auditHeartbeatInstanceCap,
  recordGatewayHeartbeat,
} from "#lib/server/enrollment/gateway-device-heartbeat.ts"
import { codedErrorResponse, rateLimitedResponse } from "#lib/server/enrollment/http.ts"
import { logger } from "#lib/server/server-logger.ts"
import { allowEnrollmentRequest, trustedClientAddress } from "#lib/server/enrollment/rate-limits.ts"
import { answerInternalIngest, readInternalIngest } from "#lib/server/internal-ingest.ts"
import type { RequestHandler } from "./$types"

const CLOCK_TOLERANCE_MS = 5 * 60_000
const LIMIT_RETRY_AFTER_SECONDS = 600

function windowWithinClock(heartbeat: GatewayDeviceHeartbeat.Heartbeat, nowMs: number): boolean {
  return (
    Date.parse(heartbeat.windowEnd) <= nowMs + CLOCK_TOLERANCE_MS &&
    Date.parse(heartbeat.windowStart) >= nowMs - GatewayDeviceHeartbeat.MAX_WINDOW_MS - CLOCK_TOLERANCE_MS
  )
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)
    if (
      !(await allowEnrollmentRequest("gateway-heartbeat", { address: trustedClientAddress(request), global: true }))
    ) {
      return rateLimitedResponse()
    }
    const ingest = await readInternalIngest(
      request,
      GatewayDeviceHeartbeat.Heartbeat,
      GatewayDeviceHeartbeat.MAX_BODY_BYTES,
    )
    if (!windowWithinClock(ingest.body, clockNowMs())) {
      return codedErrorResponse(
        400,
        "heartbeat_window_out_of_range",
        "The heartbeat window is outside the console clock.",
      )
    }
    const tenantId = await resolveConfiguredIntegrationTenantId()
    return await answerInternalIngest("gateway.deviceRefusals.heartbeat", ingest, (heartbeat) =>
      storeHeartbeat(tenantId, heartbeat),
    )
  } catch (e) {
    return handleError(e)
  }
}

async function storeHeartbeat(
  tenantId: string,
  heartbeat: GatewayDeviceHeartbeat.Heartbeat,
): Promise<{ accepted: number }> {
  const outcome = await recordGatewayHeartbeat(tenantId, heartbeat)
  if (outcome === "instance_limit") {
    logger.warn("gateway heartbeat refused: too many gateway instances this hour", {
      instanceId: heartbeat.instanceId,
      cap: HEARTBEAT_INSTANCE_CAP,
    })
    await auditHeartbeatInstanceCap(tenantId, heartbeat.instanceId)
    throw new ApiError(429, "Too many gateway instances reported this hour.", "heartbeat_instance_limit", {
      retryAfterSeconds: LIMIT_RETRY_AFTER_SECONDS,
    })
  }
  if (outcome === "window_limit") {
    logger.warn("gateway heartbeat refused: too many windows from one instance", {
      instanceId: heartbeat.instanceId,
      cap: HEARTBEAT_WINDOWS_PER_INSTANCE_HOUR,
    })
    throw new ApiError(429, "Too many heartbeat windows from this gateway this hour.", "heartbeat_window_limit", {
      retryAfterSeconds: LIMIT_RETRY_AFTER_SECONDS,
    })
  }
  return { accepted: 1 }
}
