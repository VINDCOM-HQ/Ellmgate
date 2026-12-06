import { and, desc, eq, gte } from "drizzle-orm"
import { db, withTenantDbTransaction } from "#db"
import { auditTrailTable, gatewayBudgetWarningTable } from "#schema"
import { signAuditRow, reportAuditWriteFailure } from "#lib/server/audit-signing.ts"
import { SYSTEM_AUDIT_ACTOR_ID } from "#lib/server/audit-constants.ts"
import type { BudgetLimitKind, BudgetPolicyRow } from "#lib/server/gateway-budget-scope.ts"

export const SOFT_BUDGET_AUDIT_ACTION = "gateway_budget.soft_limit_reached"

export type SoftBudgetReach = {
  readonly policy: BudgetPolicyRow
  readonly limitKind: BudgetLimitKind
  readonly periodStart: Date
}

export type BudgetWarning = {
  readonly policyId: string
  readonly scopeType: string
  readonly periodType: "daily" | "monthly"
  readonly periodStart: string
  readonly limitKind: BudgetLimitKind
}

type Tx = Parameters<Parameters<typeof withTenantDbTransaction>[1]>[0]

export async function claimSoftBudgetWarnings(
  tx: Tx,
  tenantId: string,
  reaches: readonly SoftBudgetReach[],
): Promise<BudgetWarning[]> {
  const claimed: BudgetWarning[] = []
  for (const reach of reaches) {
    const [row] = await tx
      .insert(gatewayBudgetWarningTable)
      .values({
        tenantId,
        policyId: reach.policy.id,
        periodStart: reach.periodStart,
        limitKind: reach.limitKind,
      })
      .onConflictDoNothing({ target: [gatewayBudgetWarningTable.policyId, gatewayBudgetWarningTable.periodStart] })
      .returning({ id: gatewayBudgetWarningTable.id })
    if (!row) continue
    claimed.push({
      policyId: reach.policy.id,
      scopeType: reach.policy.scopeType,
      periodType: reach.policy.periodType,
      periodStart: reach.periodStart.toISOString(),
      limitKind: reach.limitKind,
    })
  }
  return claimed
}

export async function recordSoftBudgetAudits(
  tenantId: string,
  userId: string,
  warnings: readonly BudgetWarning[],
): Promise<void> {
  for (const warning of warnings) {
    try {
      await db()
        .insert(auditTrailTable)
        .values(
          await signAuditRow({
            tenantId,
            actorId: SYSTEM_AUDIT_ACTOR_ID,
            action: SOFT_BUDGET_AUDIT_ACTION,
            resource: "gateway_budget_policy",
            resourceId: warning.policyId,
            details: {
              scopeType: warning.scopeType,
              periodType: warning.periodType,
              periodStart: warning.periodStart,
              limitKind: warning.limitKind,
              reachedByUserId: userId,
            },
          }),
        )
    } catch (error) {
      reportAuditWriteFailure(SOFT_BUDGET_AUDIT_ACTION, tenantId, error)
    }
  }
}

export type CurrentBudgetWarning = {
  readonly policyId: string
  readonly periodStart: string
  readonly limitKind: BudgetLimitKind
  readonly reachedAt: string
}

export async function listCurrentBudgetWarnings(tenantId: string, since: Date): Promise<CurrentBudgetWarning[]> {
  const rows = await withTenantDbTransaction(tenantId, (tx) =>
    tx
      .select({
        policyId: gatewayBudgetWarningTable.policyId,
        periodStart: gatewayBudgetWarningTable.periodStart,
        limitKind: gatewayBudgetWarningTable.limitKind,
        createdAt: gatewayBudgetWarningTable.createdAt,
      })
      .from(gatewayBudgetWarningTable)
      .where(and(eq(gatewayBudgetWarningTable.tenantId, tenantId), gte(gatewayBudgetWarningTable.periodStart, since)))
      .orderBy(desc(gatewayBudgetWarningTable.createdAt))
      .limit(500),
  )
  return rows.map((row) => ({
    policyId: row.policyId,
    periodStart: row.periodStart.toISOString(),
    limitKind: row.limitKind,
    reachedAt: row.createdAt.toISOString(),
  }))
}
