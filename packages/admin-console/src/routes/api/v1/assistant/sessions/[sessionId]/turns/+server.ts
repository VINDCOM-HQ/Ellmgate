import type { RequestEvent } from "@sveltejs/kit"
import { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { readIdempotencyKey } from "#lib/server/operational-log-idempotency.ts"
import { acceptOnce, requestFingerprint } from "#lib/server/assistant-idempotency.ts"
import { NO_STORE, requestIpOf, requireAssistantSession } from "#lib/server/assistant-route.ts"
import { startAssistantTurn } from "#lib/server/assistant-turn-start.ts"

export const POST = async ({ params, request }: RequestEvent) => {
  try {
    const { auth, userId, session } = await requireAssistantSession(request, params)
    const idempotencyKey = readIdempotencyKey(request)
    const body = await parseBody(request, AssistantApi.CreateTurnBody)
    const fingerprint = await requestFingerprint(["turn", session.id, JSON.stringify(body)])
    const accepted = await acceptOnce(
      { tenantId: auth.tenantId, userId },
      idempotencyKey,
      fingerprint,
      AssistantApi.AcceptedTurn,
      () => startAssistantTurn({ auth, userId, session, body, requestIp: requestIpOf(request) }),
    )
    return Response.json({ data: accepted.result }, { status: accepted.replayed ? 200 : 202, headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
