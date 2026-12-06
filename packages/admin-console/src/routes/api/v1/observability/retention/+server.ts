import { requireRole } from "#lib/server/auth.ts"
import { requireObservabilityLicense } from "#lib/server/observability-license.ts"
import { observabilityRoute } from "#lib/server/observability-route.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = (event) =>
  observabilityRoute(event, {
    authorize: (request) => requireRole(request, ["manage_platform", "view_configuration"]),
    licence: requireObservabilityLicense,
    handler: (observability) => observability.retentionPolicy.get,
  })

export const PATCH: RequestHandler = (event) =>
  observabilityRoute(event, {
    authorize: (request) => requireRole(request, "manage_platform"),
    licence: requireObservabilityLicense,
    handler: (observability) => observability.retentionPolicy.save,
  })
