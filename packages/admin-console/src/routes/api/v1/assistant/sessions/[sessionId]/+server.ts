import type { RequestEvent } from "@sveltejs/kit"
import { handleError } from "#lib/server/api-utils.ts"
import { NO_STORE, requireAssistantSession } from "#lib/server/assistant-route.ts"
import { toAssistantSession } from "#lib/server/assistant-wire.ts"

export const GET = async ({ params, request }: RequestEvent) => {
  try {
    const { session } = await requireAssistantSession(request, params)
    return Response.json({ data: toAssistantSession(session) }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
