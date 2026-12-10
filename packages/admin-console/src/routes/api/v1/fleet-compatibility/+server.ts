import { nowMs } from "@vindcom/admin-console-core/clock"
import { z } from "zod"
import { FLEET_VIEW_PERMISSIONS } from "#lib/access-permissions.ts"
import { FleetCompatibilityBody } from "#lib/fleet-compatibility-view.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { loadFleetCompatibility } from "#lib/server/fleet-compatibility.ts"
import type { RequestHandler } from "./$types"

const Query = z.strictObject({})

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireAnyPermission(request, FLEET_VIEW_PERMISSIONS)
    parseInput(Query, Object.fromEntries(url.searchParams))
    const body = FleetCompatibilityBody.parse({ data: await loadFleetCompatibility(auth.tenantId, new Date(nowMs())) })
    return Response.json(body, { headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}
