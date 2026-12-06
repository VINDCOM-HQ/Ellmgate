import { handleError } from "#lib/server/api-utils.ts"
import { botHostAccountConsole } from "#lib/server/enterprise/loaders/bot-host.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request }) => {
  try {
    const botHosts = await botHostAccountConsole(request)
    return await botHosts.user.discordConnect(request)
  } catch (e) {
    return handleError(e)
  }
}
