import { z } from "zod"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { POLICY_VIEW_PERMISSIONS } from "#lib/access-permissions.ts"
import { NO_STORE_HEADERS, handleError, parseInput } from "#lib/server/api-utils.ts"
import { EditionLimitState } from "#lib/server/edition-limit-state.ts"
import { LimitedResource } from "#lib/edition-limits.ts"
import type { RequestHandler } from "./$types"

const Query = z.strictObject({ resource: LimitedResource })

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireAnyPermission(request, POLICY_VIEW_PERMISSIONS)
    const { resource } = parseInput(Query, Object.fromEntries(url.searchParams))
    if (resource !== "policies") await requireAnyPermission(request, ["manage_ai", "view_configuration"])
    return Response.json(
      { data: await EditionLimitState.usage(auth.tenantId, resource) },
      { headers: NO_STORE_HEADERS },
    )
  } catch (e) {
    return handleError(e)
  }
}
