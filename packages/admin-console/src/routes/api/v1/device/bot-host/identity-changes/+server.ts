import { handleError } from "#lib/server/api-utils.ts"
import { loadBotHostConsole } from "#lib/server/enterprise/loaders/bot-host.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request }) => {
  try {
    const botHosts = await loadBotHostConsole()
    return await botHosts.agent.identityChange(request)
  } catch (e) {
    return handleError(e)
  }
}
