import { requirePermission } from "#lib/server/department-auth.ts"
import { requireAlertsObservabilityLicense } from "#lib/server/observability-license.ts"
import { observabilityRoute } from "#lib/server/observability-route.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = (event) =>
  observabilityRoute(event, {
    authorize: (request) => requirePermission(request, "manage_observability_dashboards"),
    licence: requireAlertsObservabilityLicense,
    handler: (observability) => observability.alerts.rules.detail,
  })

export const PATCH: RequestHandler = (event) =>
  observabilityRoute(event, {
    authorize: (request) => requirePermission(request, "manage_observability_dashboards"),
    licence: requireAlertsObservabilityLicense,
    handler: (observability) => observability.alerts.rules.update,
  })

export const DELETE: RequestHandler = (event) =>
  observabilityRoute(event, {
    authorize: (request) => requirePermission(request, "manage_observability_dashboards"),
    licence: requireAlertsObservabilityLicense,
    handler: (observability) => observability.alerts.rules.remove,
  })
