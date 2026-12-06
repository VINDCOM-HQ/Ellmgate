import { handleError } from "#lib/server/api-utils.ts"
import { botHostAccountConsole } from "#lib/server/enterprise/loaders/bot-host.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const botHosts = await botHostAccountConsole(request)
    return await botHosts.user.discordStatus(request)
  } catch (e) {
    return handleError(e)
  }
}

export const DELETE: RequestHandler = async ({ request }) => {
  try {
    const botHosts = await botHostAccountConsole(request)
    return await botHosts.user.discordDisconnect(request)
  } catch (e) {
    return handleError(e)
  }
}
