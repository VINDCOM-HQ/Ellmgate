import { db } from "#db"
import { auditTrailTable } from "#schema"
import { requireDeviceCaller } from "#lib/server/device-caller.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { parseBoundedJson, readBoundedBytes } from "#lib/server/bounded-json.ts"
import { fingerprint, readIdempotencyKey, replayOnce } from "#lib/server/operational-log-idempotency.ts"
import { logger } from "#lib/server/server-logger.ts"
import { buildAuditRows } from "#lib/server/agent-audit.ts"
import { deviceBoundCaller, sequenceHistory } from "#lib/server/agent-audit-history.ts"
import { deviceAuditScope, deviceBoundElsewhereError, isBoundElsewhere } from "#lib/server/agent-audit-binding.ts"
import { buildSequenceRows, sequenceFindings } from "#lib/server/agent-audit-sequences.ts"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { AgentAuditBatch } from "@vindcom/enterprise-core/audit/agent-audit-batch"
import { DeviceAuditBatch } from "@vindcom/platform-core/device-api/audit-batch"
import type { RequestHandler } from "./$types"
import { signAuditRows } from "#lib/server/audit-signing.ts"

export const POST: RequestHandler = async ({ request }) => {
  try {
    const caller = await requireDeviceCaller(request, "audit")
    if (caller.kind === "respond") return caller.response
    const { auth, user, enrollment } = caller
    const idempotencyKey = readIdempotencyKey(request)
    const bytes = await readBoundedBytes(request, DeviceAuditBatch.MAX_BATCH_BYTES)
    const body = parseBoundedJson(bytes, AgentAuditBatch.Batch)
    const mismatched = AgentAuditBatch.firstMismatchedEventId(body)
    if (mismatched >= 0)
      throw validationError(`events.${mismatched}.event.eventId`, "The event id does not match its category and action")
    const bodyFingerprint = await fingerprint(bytes)
    const scope = deviceAuditScope(auth, enrollment)
    if (isBoundElsewhere(await deviceBoundCaller(auth.tenantId, body.deviceId), scope)) {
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
        const actorId = user?.id ?? auth.tenantId
        const actorEmail = user?.email || auth.email
        const actor = { tenantId: auth.tenantId, actorId, actorEmail, deviceScope: scope }
        const history = await sequenceHistory(
          auth.tenantId,
          body.deviceId,
          scope,
          body.events.map((entry) => entry.sequence),
        )
        const integrityRows = buildSequenceRows(actor, body, sequenceFindings(history, body))
        if (integrityRows.length > 0) {
          logger.warn("audit ingest: device audit sequence gap or reuse", {
            tenantId: auth.tenantId,
            deviceId: body.deviceId,
            findings: integrityRows.length,
          })
          await db()
            .insert(auditTrailTable)
            .values(await signAuditRows(integrityRows))
        }
        const rows = buildAuditRows(actor, body)
        const inserted = await db()
          .insert(auditTrailTable)
          .values(await signAuditRows(rows))
          .onConflictDoNothing()
          .returning({ id: auditTrailTable.id })
        return { accepted: inserted.length, duplicate: rows.length - inserted.length }
      },
    )

    const accepted: DeviceAuditBatch.AcceptedBody = { data: outcome.reply }
    return Response.json(accepted, {
      status: outcome.replayed ? 200 : 202,
      headers: { ...enrollment.responseHeaders, "cache-control": "no-store" },
    })
  } catch (e) {
    return handleError(e)
  }
}
