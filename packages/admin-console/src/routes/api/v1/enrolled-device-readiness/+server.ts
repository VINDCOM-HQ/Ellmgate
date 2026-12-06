import { nowMs } from "@vindcom/admin-console-core/clock"
import { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"
import { requireRole } from "#lib/server/auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { enrolledDeviceReadiness } from "#lib/server/enrollment/user-key-admin.ts"
import { NO_STORE } from "#lib/server/enrollment/http.ts"
import { readGatewayFeedStatus } from "#lib/server/enrollment/gateway-feed-poll.ts"
import {
  DEVICE_ENFORCEMENT_CAPABILITY,
  listedPollers,
  readGatewayPollers,
  REPORT_MODE_CAPABILITY,
} from "#lib/server/enrollment/gateway-pollers.ts"
import { wouldRefuseCounts } from "#lib/server/enrollment/would-refuse.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_devices", "view_configuration"])
    const now = new Date(nowMs())
    const [readiness, wouldRefuse, feed, pollers] = await Promise.all([
      enrolledDeviceReadiness(auth.tenantId, now, EnrollmentUserKeyAdmin.READINESS_WINDOW_DAYS),
      wouldRefuseCounts(auth.tenantId, now, EnrollmentUserKeyAdmin.READINESS_WINDOW_DAYS),
      readGatewayFeedStatus(),
      readGatewayPollers(),
    ])
    const gateway = {
      ...feed,
      pollers:
        pollers === null
          ? null
          : listedPollers(pollers).map((poller) => ({
              replica: poller.replica,
              lastPollAt: new Date(poller.lastSeenMs).toISOString(),
              deviceEnforcement: poller.capabilities.includes(DEVICE_ENFORCEMENT_CAPABILITY),
              reportMode: poller.capabilities.includes(REPORT_MODE_CAPABILITY),
            })),
    }
    return Response.json(
      { data: EnrollmentUserKeyAdmin.Readiness.parse({ ...readiness, wouldRefuse, gateway }) },
      { headers: NO_STORE },
    )
  } catch (e) {
    return handleError(e)
  }
}
