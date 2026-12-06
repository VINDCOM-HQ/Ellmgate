import { GatewayUsageApi } from "@vindcom/platform-core/internal-api/gateway-usage"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { internalReply } from "#lib/server/internal-reply.ts"
import { fingerprint, readIdempotencyKey, replayOnce } from "#lib/server/operational-log-idempotency.ts"
import { registerGatewayExport } from "#lib/server/session-export/gateway.ts"
import { errorResponse } from "#lib/server/session-export/http.ts"
import { readJsonBody } from "#lib/server/session-export/json-body.ts"
import type { RequestHandler } from "./$types"

const ROUTE_ID = "gateway.sessionExports.register"

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)
    const idempotencyKey = readIdempotencyKey(request)
    const body = await readJsonBody(request)
    const bodyFingerprint = await fingerprint(new TextEncoder().encode(JSON.stringify(body)))
    const outcome = await replayOnce(
      ROUTE_ID,
      idempotencyKey,
      bodyFingerprint,
      GatewayUsageApi.SessionExportRegistered,
      async () => ({ data: await registerGatewayExport(request, body) }),
    )
    return internalReply(ROUTE_ID, outcome.reply, outcome.replayed ? 200 : undefined, {
      Location: `/api/v1/session-exports/${encodeURIComponent(outcome.reply.data.exportId)}`,
    })
  } catch (e) {
    return errorResponse(e)
  }
}
