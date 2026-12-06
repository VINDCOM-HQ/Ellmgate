import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { requireExploreObservabilityLicense } from "#lib/server/observability-license.ts"
import { OBSERVABILITY_VIEW_PERMISSIONS, observabilityRoute } from "#lib/server/observability-route.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = (event) =>
  observabilityRoute(event, {
    authorize: (request) => requireAnyPermission(request, OBSERVABILITY_VIEW_PERMISSIONS),
    licence: requireExploreObservabilityLicense,
    handler: (observability) => observability.explore.search,
  })
