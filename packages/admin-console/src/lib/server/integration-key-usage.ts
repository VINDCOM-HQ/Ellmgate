import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, eq, gte, lte, sql } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { auditTrailTable, integrationAccessKeyTable, tokenUsageEventTable } from "#schema"
import { ApiError } from "#lib/server/api-utils.ts"
import { validationError } from "@vindcom/platform-core/http/api-error"

export const INTEGRATION_KEY_USAGE_DEFAULT_DAYS = 30
export const INTEGRATION_KEY_USAGE_MAX_DAYS = 90

export function parseIntegrationKeyUsageDays(value: string | null): number {
  if (value === null) return INTEGRATION_KEY_USAGE_DEFAULT_DAYS
  if (!/^\d+$/.test(value)) throw validationError("days", "Must be an integer between 1 and 90")
  const days = Number(value)
  if (days < 1 || days > INTEGRATION_KEY_USAGE_MAX_DAYS) {
    throw validationError("days", "Must be an integer between 1 and 90")
  }
  return days
}

function numberValue(value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

export async function loadIntegrationKeyUsage(params: { tenantId: string; keyId: string; days: number; now?: Date }) {
  const to = params.now ?? new Date(nowMs())
  const from = new Date(to.getTime() - params.days * 86_400_000)

  return withTenantDbTransaction(params.tenantId, async (tx) => {
    const [key] = await tx
      .select({
        id: integrationAccessKeyTable.id,
        agentRegistrationId: integrationAccessKeyTable.agentRegistrationId,
      })
      .from(integrationAccessKeyTable)
      .where(
        and(eq(integrationAccessKeyTable.tenantId, params.tenantId), eq(integrationAccessKeyTable.id, params.keyId)),
      )
      .limit(1)

    if (!key) throw new ApiError(404, "integration access key not found")

    const auditKeyMatch = sql`${auditTrailTable.details}->>'integrationKeyId' = ${params.keyId}`
    const [requestRows, usageRows, modelRows] = await Promise.all([
      tx
        .select({
          total: sql<number>`COUNT(*)::int`.as("total"),
          success: sql<number>`COUNT(*) FILTER (WHERE ${auditTrailTable.action} = 'gateway.chat.success')::int`.as(
            "success",
          ),
          errors:
            sql<number>`COUNT(*) FILTER (WHERE ${auditTrailTable.action} IN ('gateway.chat.error', 'gateway.chat.policy_denied', 'gateway.chat.quota_exceeded'))::int`.as(
              "errors",
            ),
          cancelled: sql<number>`COUNT(*) FILTER (WHERE ${auditTrailTable.action} = 'gateway.chat.cancelled')::int`.as(
            "cancelled",
          ),
        })
        .from(auditTrailTable)
        .where(
          and(
            eq(auditTrailTable.tenantId, params.tenantId),
            eq(auditTrailTable.resource, "llm_chat"),
            gte(auditTrailTable.createdAt, from),
            lte(auditTrailTable.createdAt, to),
            auditKeyMatch,
          ),
        ),
      key.agentRegistrationId
        ? tx
            .select({
              inputTokens: sql<string>`COALESCE(SUM(${tokenUsageEventTable.inputTokens}), 0)::bigint`.as(
                "input_tokens",
              ),
              outputTokens: sql<string>`COALESCE(SUM(${tokenUsageEventTable.outputTokens}), 0)::bigint`.as(
                "output_tokens",
              ),
              reasoningTokens: sql<string>`COALESCE(SUM(${tokenUsageEventTable.reasoningTokens}), 0)::bigint`.as(
                "reasoning_tokens",
              ),
              cacheReadTokens: sql<string>`COALESCE(SUM(${tokenUsageEventTable.cacheReadTokens}), 0)::bigint`.as(
                "cache_read_tokens",
              ),
              cacheWriteTokens: sql<string>`COALESCE(SUM(${tokenUsageEventTable.cacheWriteTokens}), 0)::bigint`.as(
                "cache_write_tokens",
              ),
              estimatedCostMicroCents: sql<string>`COALESCE(SUM(${tokenUsageEventTable.costMicroCents}), 0)::bigint`.as(
                "estimated_cost_micro_cents",
              ),
              averageLatencyMs: sql<
                number | null
              >`ROUND(AVG(${tokenUsageEventTable.latencyMs}) FILTER (WHERE ${tokenUsageEventTable.latencyMs} IS NOT NULL))::int`.as(
                "average_latency_ms",
              ),
            })
            .from(tokenUsageEventTable)
            .where(
              and(
                eq(tokenUsageEventTable.tenantId, params.tenantId),
                eq(tokenUsageEventTable.agentId, key.agentRegistrationId),
                gte(tokenUsageEventTable.eventTime, from),
                lte(tokenUsageEventTable.eventTime, to),
              ),
            )
        : Promise.resolve([]),
      key.agentRegistrationId
        ? tx
            .select({
              provider: tokenUsageEventTable.provider,
              model: tokenUsageEventTable.model,
              requests: sql<number>`COUNT(*)::int`.as("requests"),
              inputTokens: sql<string>`COALESCE(SUM(${tokenUsageEventTable.inputTokens}), 0)::bigint`.as(
                "input_tokens",
              ),
              outputTokens: sql<string>`COALESCE(SUM(${tokenUsageEventTable.outputTokens}), 0)::bigint`.as(
                "output_tokens",
              ),
              estimatedCostMicroCents: sql<string>`COALESCE(SUM(${tokenUsageEventTable.costMicroCents}), 0)::bigint`.as(
                "estimated_cost_micro_cents",
              ),
            })
            .from(tokenUsageEventTable)
            .where(
              and(
                eq(tokenUsageEventTable.tenantId, params.tenantId),
                eq(tokenUsageEventTable.agentId, key.agentRegistrationId),
                gte(tokenUsageEventTable.eventTime, from),
                lte(tokenUsageEventTable.eventTime, to),
              ),
            )
            .groupBy(tokenUsageEventTable.provider, tokenUsageEventTable.model)
            .orderBy(sql`COUNT(*) DESC`, tokenUsageEventTable.provider, tokenUsageEventTable.model)
        : Promise.resolve([]),
    ])

    const requests = requestRows[0]
    const usage = usageRows[0]
    const input = numberValue(usage?.inputTokens)
    const output = numberValue(usage?.outputTokens)
    const reasoning = numberValue(usage?.reasoningTokens)
    const cacheRead = numberValue(usage?.cacheReadTokens)
    const cacheWrite = numberValue(usage?.cacheWriteTokens)

    return {
      keyId: key.id,
      agentRegistrationId: key.agentRegistrationId,
      window: { days: params.days, from: from.toISOString(), to: to.toISOString() },
      requests: {
        total: numberValue(requests?.total),
        success: numberValue(requests?.success),
        errors: numberValue(requests?.errors),
        cancelled: numberValue(requests?.cancelled),
      },
      tokens: {
        input,
        output,
        reasoning,
        cacheRead,
        cacheWrite,
        total: input + output,
      },
      estimatedCostMicroCents: numberValue(usage?.estimatedCostMicroCents),
      averageLatencyMs: usage?.averageLatencyMs == null ? null : numberValue(usage.averageLatencyMs),
      models: modelRows.map((row) => {
        const modelInput = numberValue(row.inputTokens)
        const modelOutput = numberValue(row.outputTokens)
        return {
          provider: row.provider,
          model: row.model,
          requests: numberValue(row.requests),
          inputTokens: modelInput,
          outputTokens: modelOutput,
          totalTokens: modelInput + modelOutput,
          estimatedCostMicroCents: numberValue(row.estimatedCostMicroCents),
        }
      }),
      coverage: {
        requests: "gateway_audit" as const,
        tokens: "token_usage_events" as const,
        cost: "estimated_when_recorded" as const,
      },
    }
  })
}
