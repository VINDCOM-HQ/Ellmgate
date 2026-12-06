import { handleError } from "#lib/server/api-utils.ts"
import { botHostAccountConsole } from "#lib/server/enterprise/loaders/bot-host.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const botHosts = await botHostAccountConsole(request)
    return await botHosts.user.discordAuthorization(request, params.flowId)
  } catch (e) {
    return handleError(e)
  }
}
