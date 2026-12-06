import { requireAnyPermission, requirePermission } from "#lib/server/department-auth.ts"
import { requireAlertsObservabilityLicense } from "#lib/server/observability-license.ts"
import { OBSERVABILITY_VIEW_PERMISSIONS, observabilityRoute } from "#lib/server/observability-route.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = (event) =>
  observabilityRoute(event, {
    authorize: (request) => requireAnyPermission(request, OBSERVABILITY_VIEW_PERMISSIONS),
    licence: requireAlertsObservabilityLicense,
    handler: (observability) => observability.alerts.rules.list,
  })

export const POST: RequestHandler = (event) =>
  observabilityRoute(event, {
    authorize: (request) => requirePermission(request, "manage_observability_dashboards"),
    licence: requireAlertsObservabilityLicense,
    handler: (observability) => observability.alerts.rules.create,
  })
