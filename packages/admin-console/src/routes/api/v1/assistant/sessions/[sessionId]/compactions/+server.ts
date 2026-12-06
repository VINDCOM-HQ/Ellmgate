import type { RequestEvent } from "@sveltejs/kit"
import { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { readIdempotencyKey } from "#lib/server/operational-log-idempotency.ts"
import { acceptOnce, requestFingerprint } from "#lib/server/assistant-idempotency.ts"
import { NO_STORE, requestIpOf, requireAssistantSession } from "#lib/server/assistant-route.ts"
import { startAssistantCompaction } from "#lib/server/assistant-compaction-turn.ts"

export const POST = async ({ params, request }: RequestEvent) => {
  try {
    const { auth, userId, session } = await requireAssistantSession(request, params)
    const idempotencyKey = readIdempotencyKey(request)
    await parseBody(request, AssistantApi.CreateCompactionBody)
    const fingerprint = await requestFingerprint(["compaction", session.id])
    const accepted = await acceptOnce(
      { tenantId: auth.tenantId, userId },
      idempotencyKey,
      fingerprint,
      AssistantApi.AcceptedCompaction,
      () => startAssistantCompaction({ auth, userId, session, requestIp: requestIpOf(request) }),
    )
    return Response.json({ data: accepted.result }, { status: accepted.replayed ? 200 : 202, headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
