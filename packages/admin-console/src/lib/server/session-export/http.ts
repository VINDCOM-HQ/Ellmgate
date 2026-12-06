import { nowMs } from "@vindcom/admin-console-core/clock"
import type { SessionExport } from "@vindcom/platform-core/schemas/session-export"
import { ApiError, createdLocation, handleError } from "#lib/server/api-utils.ts"
import { validateCsrf, type AuthContext } from "#lib/server/auth.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import { resolveExportActor, type ExportActor } from "./access"
import {
  actorFromAuth,
  auditExport,
  type ExportAuditActor,
  type ExportAuditAction,
  type ExportAuditDetails,
} from "./audit"
import { SessionExportRateLimited } from "./limits"
import { loadEffectivePolicy, type Edition } from "./policy"

export const NO_STORE = { "Cache-Control": "no-store" } as const

export type ExportRequestContext = {
  readonly auth: AuthContext
  readonly request: Request
  readonly actor: ExportActor
  readonly audit: ExportAuditActor
  readonly policy: SessionExport.Policy
  readonly edition: Edition
  readonly now: Date
}

export function ok(data: unknown, status = 200): Response {
  return Response.json({ data }, { status, headers: NO_STORE })
}

export function stored(request: Request, data: { readonly id: string }, status: 200 | 201): Response {
  return Response.json({ data }, { status, headers: { ...NO_STORE, Location: createdLocation(request, data.id) } })
}

export function noContent(): Response {
  return new Response(null, { status: 204, headers: NO_STORE })
}

export function errorResponse(error: unknown): Response {
  const response = withNoStore(handleError(error))
  if (!(error instanceof SessionExportRateLimited)) return response
  const headers = new Headers(response.headers)
  headers.set("Retry-After", String(error.retryAfterSeconds))
  return new Response(response.body, { status: response.status, headers })
}

export function enforceCsrf(auth: AuthContext, request: Request): void {
  if (auth.session) validateCsrf(request, auth.session)
}

export async function buildContext(auth: AuthContext, request: Request): Promise<ExportRequestContext> {
  const [actor, effective] = await Promise.all([resolveExportActor(auth), loadEffectivePolicy(auth.tenantId)])
  return {
    auth,
    request,
    actor,
    audit: actorFromAuth(auth, actor.userId),
    policy: effective.policy,
    edition: effective.edition,
    now: new Date(nowMs()),
  }
}

export async function record(
  ctx: Pick<ExportRequestContext, "audit" | "request">,
  action: ExportAuditAction,
  status: number,
  exportId?: string,
  details?: ExportAuditDetails,
): Promise<void> {
  await auditExport({ actor: ctx.audit, request: ctx.request, action, status, exportId, details })
}

export async function denyAsNotFound(
  ctx: Pick<ExportRequestContext, "audit" | "request">,
  attempted: string,
  exportId?: string,
): Promise<never> {
  await record(ctx, "denied", 404, exportId, { attempted })
  throw new ApiError(404, "Session export not found")
}

export async function guardRateLimit(
  ctx: Pick<ExportRequestContext, "audit" | "request">,
  attempted: string,
  run: () => Promise<void>,
  exportId?: string,
): Promise<void> {
  try {
    await run()
  } catch (error) {
    if (error instanceof SessionExportRateLimited) await record(ctx, "rate_limited", 429, exportId, { attempted })
    throw error
  }
}
