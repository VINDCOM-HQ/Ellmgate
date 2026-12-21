import { nowMs } from "@vindcom/admin-console-core/clock"
import { GatewayUsageApi } from "@vindcom/platform-core/internal-api/gateway-usage"
import { z } from "zod"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { resolveGatewayUserId } from "#lib/server/gateway-user.ts"
import { resolveUsageValuation } from "#lib/server/usage-pricing.ts"
import { resolveIntegrationAgentForUsage } from "#lib/server/integration-service-user.ts"
import { TOKEN_USAGE_SOURCES, usageSourceForClient, type TokenUsageSource } from "#lib/server/token-usage-source.ts"
import { isEvaluationServicePrincipal } from "#lib/server/service-principal.ts"
import { recordUsageEntry } from "#lib/server/usage-ledger.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import { readIdempotencyKey } from "#lib/server/operational-log-idempotency.ts"
import { validationError } from "@vindcom/platform-core/http/api-error"
import type { RequestHandler } from "./$types"
import { usageRecordRefused } from "#lib/server/principal-refusals.ts"

function resolveRecordUsageSource(input: {
  body: z.infer<typeof GatewayUsageApi.UsageRecordRequest>
  servicePrincipal: boolean
  agentId: string | null
}): TokenUsageSource | null {
  if (input.servicePrincipal) {
    if (input.agentId !== null) throw usageRecordRefused()
    return TOKEN_USAGE_SOURCES.EVALUATION
  }
  if (input.body.usageSource !== undefined) throw usageRecordRefused()
  return usageSourceForClient({
    clientId: input.body.clientId,
    clientType: input.body.clientType,
    integration: input.agentId !== null,
  })
}

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    requireGatewayService(request)

    const idempotencyKey = readIdempotencyKey(request)
    const body = await parseBody(request, GatewayUsageApi.UsageRecordRequest)

    const tenantId = await gatewayDeploymentTenantId()
    const user = await resolveGatewayUserId(tenantId, params.userId)

    let agentId: string | null = null
    if (body.agentId) {
      agentId = await resolveIntegrationAgentForUsage({
        tenantId,
        userId: user.id,
        agentId: body.agentId,
      })
      if (!agentId) {
        throw usageRecordRefused()
      }
    }

    const usageSource = resolveRecordUsageSource({
      body,
      servicePrincipal: isEvaluationServicePrincipal(user),
      agentId,
    })

    const eventTime = body.occurredAt ? new Date(body.occurredAt) : new Date(nowMs())
    if (eventTime.getTime() > nowMs() + 300_000) throw validationError("occurredAt", "Must not be in the future")
    const valuation = await resolveUsageValuation({
      tenantId,
      providerId: body.providerId,
      modelId: body.modelId,
      inputTokens: body.inputTokens,
      outputTokens: body.outputTokens,
      cacheReadTokens: body.cacheReadTokens,
      cacheWriteTokens: body.cacheWriteTokens,
    })

    const result = await recordUsageEntry({
      tenantId,
      userId: user.id,
      agentId,
      usageSource,
      personaName: body.personaName ?? null,
      sessionId: body.sessionId ?? null,
      traceId: body.requestId ?? null,
      idempotencyKey,
      model: body.modelId,
      provider: body.providerId,
      inputTokens: body.inputTokens,
      outputTokens: body.outputTokens,
      reasoningTokens: body.reasoningTokens,
      cacheReadTokens: body.cacheReadTokens,
      cacheWriteTokens: body.cacheWriteTokens,
      costMicroCents: valuation.costMicroCents,
      valuation,
      measurementSource: body.measurementSource,
      reservationId: body.reservationId,
      latencyMs: body.durationMs ?? null,
      eventTime,
    })

    return internalData("gateway.quota.record", { duplicate: result.duplicate }, result.duplicate ? 200 : 202)
  } catch (e) {
    return handleError(e)
  }
}
