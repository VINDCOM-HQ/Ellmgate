import type { RequestEvent } from "@sveltejs/kit"
import { z } from "zod"
import { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
import { ApiError, handleError, parseBody, parseInput } from "#lib/server/api-utils.ts"
import { NO_STORE, requireAssistantSession } from "#lib/server/assistant-route.ts"
import { cancelAssistantTurn } from "#lib/server/assistant-turns.ts"
import { emitAssistantEvent } from "#lib/server/assistant-events.ts"

const TurnParams = z.object({ turnId: AssistantApi.Id })
const CancellationBody = z.strictObject({})

export const POST = async ({ params, request }: RequestEvent) => {
  try {
    const { auth, userId, session } = await requireAssistantSession(request, params)
    const { turnId } = parseInput(TurnParams, { turnId: params.turnId })
    await parseBody(request, CancellationBody)
    const scope = { tenantId: auth.tenantId, userId, sessionId: session.id }
    const outcome = await cancelAssistantTurn(scope, turnId)
    if (outcome.kind === "not_found") {
      throw new ApiError(404, "No assistant turn with this id is running in this session", "turn_not_found")
    }
    if (outcome.orphaned) {
      emitAssistantEvent(
        { tenantId: auth.tenantId, userId },
        { type: "session.turn.cancelled", sessionId: session.id, turnId: outcome.turnId },
      )
    }
    const data: AssistantApi.Cancellation = { sessionId: session.id, turnId: outcome.turnId }
    return Response.json({ data }, { status: 202, headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
