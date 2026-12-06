import { requirePermission } from "#lib/server/department-auth.ts"
import { requireLogsObservabilityLicense } from "#lib/server/observability-license.ts"
import { observabilityRoute } from "#lib/server/observability-route.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = (event) =>
  observabilityRoute(event, {
    authorize: (request) => requirePermission(request, "view_operational_logs"),
    licence: requireLogsObservabilityLicense,
    handler: (observability) => observability.logs.query,
  })
