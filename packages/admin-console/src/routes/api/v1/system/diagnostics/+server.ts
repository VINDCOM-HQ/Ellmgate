import type { SystemHealth } from "@vindcom/platform-core/schemas/system-health"
import { requireRole } from "#lib/server/auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { ssoEnvConfigured } from "#lib/server/auth-mode.ts"
import { probeDatabase, probeRedis } from "#lib/server/system-probes.ts"
import type { RequestHandler } from "./$types"
import { validationError } from "@vindcom/platform-core/http/api-error"

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    await requireRole(request, ["manage_platform", "view_configuration"])
    if (url.search !== "") throw validationError("", "This route takes no query parameters")
    const [database, redis] = await Promise.all([probeDatabase(), probeRedis()])
    const data: SystemHealth.Diagnostics = { database, redis, ssoConfigured: ssoEnvConfigured() }
    return Response.json({ data }, { headers: { "cache-control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}
