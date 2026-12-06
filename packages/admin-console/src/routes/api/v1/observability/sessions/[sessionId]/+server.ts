import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { SESSION_ACTIVITY_PERMISSIONS } from "#lib/server/observability-access.ts"
import { requireSessionObservabilityLicense } from "#lib/server/observability-license.ts"
import { observabilityRoute } from "#lib/server/observability-route.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = (event) =>
  observabilityRoute(event, {
    authorize: (request) => requireAnyPermission(request, SESSION_ACTIVITY_PERMISSIONS),
    licence: requireSessionObservabilityLicense,
    handler: (observability) => observability.sessions.detail,
  })
