import { handleError } from "#lib/server/api-utils.ts"
import { botHostAdminConsole } from "#lib/server/enterprise/loaders/bot-host.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    const botHosts = await botHostAdminConsole(request)
    return await botHosts.admin.registrationToken(request, params.id)
  } catch (e) {
    return handleError(e)
  }
}
