import type {
  ObservabilityConsoleModule,
  ObservabilityRouteContext,
  ObservabilityRouteHandler,
} from "@vindcom/platform-core/enterprise-contracts/observability-console"
import { handleError } from "#lib/server/api-utils.ts"
import { auditLog } from "#lib/server/audit.ts"
import type { AuthContext } from "#lib/server/auth.ts"
import { getMergedPermissionFlags } from "#lib/server/department-auth.ts"
import { requireObservabilityConsole } from "#lib/server/enterprise/loaders/observability-console.ts"
import { resolveObservabilityAccess } from "#lib/server/observability-access.ts"
import { resolveObservabilityEvidenceAccess } from "#lib/server/observability-evidence-access.ts"

export const OBSERVABILITY_VIEW_PERMISSIONS = ["view_observability_dashboards", "view_operational_logs"] as const

export type ObservabilityRouteEvent = {
  readonly request: Request
  readonly url: URL
  readonly params: Readonly<Partial<Record<string, string>>>
}

export type ObservabilityRouteGate = {
  readonly authorize: (request: Request) => Promise<AuthContext>
  readonly licence: (tenantId: string) => Promise<void>
  readonly handler: (observability: ObservabilityConsoleModule) => ObservabilityRouteHandler
}

export function observabilityRouteContext(
  event: ObservabilityRouteEvent,
  auth: AuthContext,
): ObservabilityRouteContext {
  return {
    request: event.request,
    url: event.url,
    params: event.params,
    tenantId: auth.tenantId,
    userId: auth.userId,
    email: auth.email,
    permissionFlags: () => getMergedPermissionFlags(auth),
    observabilityAccess: () => resolveObservabilityAccess(auth),
    evidenceAccess: () => resolveObservabilityEvidenceAccess(auth),
    audit: (status, entry) => auditLog(auth, event.request, status, entry),
  }
}

export async function observabilityRoute(
  event: ObservabilityRouteEvent,
  gate: ObservabilityRouteGate,
): Promise<Response> {
  try {
    const auth = await gate.authorize(event.request)
    await gate.licence(auth.tenantId)
    const observability = await requireObservabilityConsole()
    return await gate.handler(observability)(observabilityRouteContext(event, auth))
  } catch (e) {
    return handleError(e)
  }
}
