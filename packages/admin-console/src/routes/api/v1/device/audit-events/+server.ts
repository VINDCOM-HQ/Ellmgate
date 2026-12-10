import { requireDeviceCaller } from "#lib/server/device-caller.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { readBoundedBytes } from "#lib/server/bounded-json.ts"
import { fingerprint, readIdempotencyKey, replayOnce } from "#lib/server/operational-log-idempotency.ts"
import { logger } from "#lib/server/server-logger.ts"
import { deviceAuditScope, deviceBoundElsewhereError, isBoundElsewhere } from "#lib/server/agent-audit-binding.ts"
import { deviceAuditBoundCaller, ingestDeviceAuditBatch } from "#lib/server/device-audit-ingest.ts"
import { recordsFullAuditDetail } from "#lib/server/audit-detail-edition.ts"
import { clearAuditBatchSignal, parseDeviceAuditBatch, signalContext } from "#lib/server/client-compatibility-signals.ts"
import { DeviceAuditBatch } from "@vindcom/platform-core/device-api/audit-batch"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request }) => {
  try {
    const caller = await requireDeviceCaller(request, "audit")
    if (caller.kind === "respond") return caller.response
    const { auth, user, enrollment } = caller
    const idempotencyKey = readIdempotencyKey(request)
    const bytes = await readBoundedBytes(request, DeviceAuditBatch.MAX_BATCH_BYTES)
    const signals = signalContext(request, auth.tenantId, user?.id ?? null)
    const scope = deviceAuditScope(auth, enrollment)
    const boundHere = async (deviceId: string) =>
      !isBoundElsewhere(await deviceAuditBoundCaller(auth.tenantId, deviceId), scope)
    const body = await parseDeviceAuditBatch(bytes, signals, boundHere)
    const bodyFingerprint = await fingerprint(bytes)
    if (!(await boundHere(body.deviceId))) {
      logger.warn("audit ingest: device audit trail belongs to another account", {
        tenantId: auth.tenantId,
        deviceId: body.deviceId,
      })
      throw deviceBoundElsewhereError()
    }

    const outcome = await replayOnce(
      `device-audit:${auth.tenantId}:${auth.userId}`,
      idempotencyKey,
      bodyFingerprint,
      DeviceAuditBatch.Accepted,
      async () => {
        if (!user) {
          logger.warn("audit ingest: actor unprovisioned, recording under tenant actor", {
            tenantId: auth.tenantId,
            idpUserId: auth.userId,
            deviceId: body.deviceId,
          })
        }
        const actor = {
          tenantId: auth.tenantId,
          actorId: user?.id ?? auth.tenantId,
          actorEmail: user?.email || auth.email,
          deviceScope: scope,
        }
        const full = await recordsFullAuditDetail(auth.tenantId)
        return ingestDeviceAuditBatch({ actor, batch: body, full })
      },
    )

    await clearAuditBatchSignal(signals, body.deviceId)
    const accepted: DeviceAuditBatch.AcceptedBody = { data: outcome.reply }
    return Response.json(accepted, {
      status: outcome.replayed ? 200 : 202,
      headers: { ...enrollment.responseHeaders, "cache-control": "no-store" },
    })
  } catch (e) {
    return handleError(e)
  }
}
