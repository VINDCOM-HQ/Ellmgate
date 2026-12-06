import { handleError } from "#lib/server/api-utils.ts"
import { botHostAdminConsole } from "#lib/server/enterprise/loaders/bot-host.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    const botHosts = await botHostAdminConsole(request)
    return await botHosts.admin.hostAction(request, params.id, "suspend")
  } catch (e) {
    return handleError(e)
  }
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const botHosts = await botHostAdminConsole(request)
    const resumed = await botHosts.admin.hostAction(request, params.id, "resume")
    if (!resumed.ok) return resumed
    await resumed.body?.cancel()
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}
