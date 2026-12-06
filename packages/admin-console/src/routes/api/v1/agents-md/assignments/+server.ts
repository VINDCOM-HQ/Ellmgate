import { requireRole } from "#lib/server/auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import { noStoreJson } from "#lib/server/agents-md/http.ts"
import { listAgentsMdAssignments } from "#lib/server/agents-md/assignments.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_ai", "view_configuration"])
    return noStoreJson(await listAgentsMdAssignments(auth.tenantId))
  } catch (e) {
    return withNoStore(handleError(e))
  }
}
