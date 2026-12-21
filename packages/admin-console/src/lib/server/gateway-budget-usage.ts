import { and, sql } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { gatewayBudgetReservationTable, type GatewayBudgetPolicyPeriodType } from "#schema"
import {
  budgetPeriodStart,
  policyUsageConditions,
  type BudgetUsage,
  type BudgetUsageScope,
} from "#lib/server/gateway-budget-scope.ts"

type Tx = Parameters<Parameters<typeof withTenantDbTransaction>[1]>[0]

export type BudgetUsagePolicy = BudgetUsageScope & { readonly periodType: GatewayBudgetPolicyPeriodType }

export type GatewayBudgetPeriodUsage = {
  readonly periodStart: string
  readonly requests: number
  readonly tokens: number
  readonly costMicroCents: number
}

export async function readPolicyUsage(
  tx: Tx,
  policy: BudgetUsagePolicy,
  tenantId: string,
  now: Date,
): Promise<BudgetUsage> {
  const table = gatewayBudgetReservationTable
  const [used] = await tx
    .select({
      requests: sql<number>`COUNT(*)::int`.as("requests"),
      tokens: sql<string>`COALESCE(SUM(CASE
        WHEN ${table.status} = 'settled'
          AND ${table.actualInputTokens} IS NOT NULL
          AND ${table.actualOutputTokens} IS NOT NULL
          THEN ${table.actualInputTokens} + ${table.actualOutputTokens}
        ELSE ${table.reservedInputTokens} + ${table.reservedOutputTokens}
      END), 0)::bigint`.as("tokens"),
      costs: sql<string>`COALESCE(SUM(CASE
        WHEN ${table.status} = 'settled'
          THEN COALESCE(${table.actualCostMicroCents}, ${table.reservedCostMicroCents})
        ELSE ${table.reservedCostMicroCents}
      END), 0)::bigint`.as("costs"),
      unknownTokens: sql<number>`COUNT(*) FILTER (WHERE
        (${table.status} = 'settled' AND (${table.actualInputTokens} IS NULL OR ${table.actualOutputTokens} IS NULL))
        OR (${table.status} = 'reserved' AND (${table.reservedInputTokens} IS NULL OR ${table.reservedOutputTokens} IS NULL))
      )::int`.as("unknown_tokens"),
      unknownCosts: sql<number>`COUNT(*) FILTER (WHERE
        (${table.status} = 'settled' AND ${table.actualCostMicroCents} IS NULL AND ${table.reservedCostMicroCents} IS NULL)
        OR (${table.status} = 'reserved' AND ${table.reservedCostMicroCents} IS NULL)
      )::int`.as("unknown_costs"),
    })
    .from(table)
    .where(and(...policyUsageConditions(policy, tenantId, budgetPeriodStart(policy.periodType, now))))
  return {
    requests: Number(used?.requests ?? 0),
    tokens: Number(used?.tokens ?? 0),
    costs: Number(used?.costs ?? 0),
    unknownTokens: Number(used?.unknownTokens ?? 0),
    unknownCosts: Number(used?.unknownCosts ?? 0),
  }
}

export async function readGatewayBudgetUsage(
  tenantId: string,
  policies: readonly (BudgetUsagePolicy & { readonly id: string })[],
  now: Date,
): Promise<ReadonlyMap<string, GatewayBudgetPeriodUsage>> {
  if (policies.length === 0) return new Map()
  try {
    const entries = await withTenantDbTransaction(tenantId, async (tx) => {
      const rows: [string, GatewayBudgetPeriodUsage][] = []
      for (const policy of policies) {
        const usage = await readPolicyUsage(tx, policy, tenantId, now)
        rows.push([
          policy.id,
          {
            periodStart: budgetPeriodStart(policy.periodType, now).toISOString(),
            requests: usage.requests,
            tokens: usage.tokens,
            costMicroCents: usage.costs,
          },
        ])
      }
      return rows
    })
    return new Map(entries)
  } catch {
    return new Map()
  }
}
