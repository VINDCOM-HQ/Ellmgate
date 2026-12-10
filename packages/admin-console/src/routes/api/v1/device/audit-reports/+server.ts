import { requireDeviceCaller } from "#lib/server/device-caller.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { readBoundedJson } from "#lib/server/bounded-json.ts"
import { logger } from "#lib/server/server-logger.ts"
import { deviceAuditScope, deviceBoundElsewhereError, isBoundElsewhere } from "#lib/server/agent-audit-binding.ts"
import { deviceAuditBoundCaller } from "#lib/server/device-audit-ingest.ts"
import { recordDeviceAuditReport } from "#lib/server/device-audit-report.ts"
import { AuditReport } from "@vindcom/platform-core/device-api/audit-report"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request }) => {
  try {
    const caller = await requireDeviceCaller(request, "audit")
    if (caller.kind === "respond") return caller.response
    const { auth, user, enrollment } = caller
    const body = await readBoundedJson(request, AuditReport.Body, AuditReport.MAX_BODY_BYTES)
    const scope = deviceAuditScope(auth, enrollment)
    if (isBoundElsewhere(await deviceAuditBoundCaller(auth.tenantId, body.deviceId), scope)) {
      logger.warn("audit report: device audit trail belongs to another account", {
        tenantId: auth.tenantId,
        deviceId: body.deviceId,
      })
      throw deviceBoundElsewhereError()
    }
    const actor = {
      tenantId: auth.tenantId,
      actorId: user?.id ?? auth.tenantId,
      actorEmail: user?.email || auth.email,
      deviceScope: scope,
    }
    const outcome = await recordDeviceAuditReport(actor, body)
    const reply: AuditReport.ReplyBody = { data: outcome }
    return Response.json(reply, {
      status: outcome.recorded ? 202 : 200,
      headers: { ...enrollment.responseHeaders, "cache-control": "no-store" },
    })
  } catch (e) {
    return handleError(e)
  }
}
