import { z } from "zod"
import type {
  EvaluationsGatewayHandlers,
  EvaluationsHttpMethod,
  EvaluationsRouteKey,
  EvaluationsRunTarget,
} from "@vindcom/platform-core/enterprise-contracts/evaluations"
import { ApiError, handleError } from "#lib/server/api-utils.ts"
import { auditLog } from "#lib/server/audit.ts"
import { requireRole } from "#lib/server/auth.ts"
import { areaRequirement } from "#lib/access-permissions.ts"
import { requireEvaluationsLicense } from "#lib/server/edition-gates.ts"
import { requireEvaluations } from "#lib/server/enterprise/loaders/evaluations.ts"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { issuesValidationError } from "@vindcom/platform-core/http/api-error"

type EvaluationsRouteEvent = {
  readonly request: Request
  readonly url: URL
  readonly params: Readonly<Partial<Record<string, string>>>
}

type EvaluationsGatewayRunEvent = {
  readonly request: Request
  readonly params: Readonly<Partial<Record<string, string>>>
}

export type EvaluationsGatewayRunOperation = Exclude<keyof EvaluationsGatewayHandlers, "claims">

const RunId = z.string().uuid()

export async function resolveEvalRunTarget(
  params: Readonly<Partial<Record<string, string>>>,
): Promise<EvaluationsRunTarget> {
  const parsed = RunId.safeParse(params.runId)
  if (!parsed.success) throw issuesValidationError(parsed.error)
  return { tenantId: await gatewayDeploymentTenantId(), runId: parsed.data }
}

export async function evaluationsRoute(
  event: EvaluationsRouteEvent,
  key: EvaluationsRouteKey,
  method: EvaluationsHttpMethod,
): Promise<Response> {
  try {
    const auth = await requireRole(event.request, areaRequirement("ai", method))
    await requireEvaluationsLicense(auth.tenantId)
    const evaluations = await requireEvaluations()
    const handler = evaluations.routes[key][method]
    if (!handler) throw new ApiError(405, "Method not allowed")
    return await handler({
      request: event.request,
      url: event.url,
      params: event.params,
      tenantId: auth.tenantId,
      userId: auth.userId,
      audit: (status, entry) => auditLog(auth, event.request, status, entry),
    })
  } catch (e) {
    return handleError(e)
  }
}

export async function evaluationsGatewayRunRoute(
  event: EvaluationsGatewayRunEvent,
  operation: EvaluationsGatewayRunOperation,
): Promise<Response> {
  try {
    requireGatewayService(event.request)
    const target = await resolveEvalRunTarget(event.params)
    await requireEvaluationsLicense(target.tenantId)
    const evaluations = await requireEvaluations()
    return await evaluations.gateway[operation](event.request, target)
  } catch (e) {
    return handleError(e)
  }
}
