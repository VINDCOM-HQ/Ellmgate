import { requireRole } from "#lib/server/auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import { noStoreJson, requireUuidParam } from "#lib/server/agents-md/http.ts"
import { parseTestGroups, resolveAgentsMdEffectiveForUser } from "#lib/server/agents-md/effective.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireRole(request, ["manage_ai", "view_configuration"])
    const userId = requireUuidParam(url.searchParams.get("userId") ?? undefined, "userId")
    const groups = parseTestGroups(url.searchParams.get("groups"))
    return noStoreJson(await resolveAgentsMdEffectiveForUser(auth.tenantId, userId, groups))
  } catch (e) {
    return withNoStore(handleError(e))
  }
}
