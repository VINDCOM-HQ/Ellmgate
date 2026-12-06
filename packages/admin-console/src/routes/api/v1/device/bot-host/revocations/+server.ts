import { handleError } from "#lib/server/api-utils.ts"
import { loadBotHostConsole } from "#lib/server/enterprise/loaders/bot-host.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const botHosts = await loadBotHostConsole()
    return await botHosts.agent.revocations(request)
  } catch (e) {
    return handleError(e)
  }
}
