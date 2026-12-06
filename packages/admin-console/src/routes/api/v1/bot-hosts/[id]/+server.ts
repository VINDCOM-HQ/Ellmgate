import { handleError } from "#lib/server/api-utils.ts"
import { botHostAdminConsole } from "#lib/server/enterprise/loaders/bot-host.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const botHosts = await botHostAdminConsole(request)
    return await botHosts.admin.getHost(request, params.id)
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request, params }) => {
  try {
    const botHosts = await botHostAdminConsole(request)
    return await botHosts.admin.updateHost(request, params.id)
  } catch (e) {
    return handleError(e)
  }
}
