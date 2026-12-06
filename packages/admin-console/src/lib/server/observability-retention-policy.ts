import { eq } from "drizzle-orm"
import { db } from "#db"
import { observabilityRetentionTable } from "#schema"
import { ObservabilityRetention } from "@vindcom/platform-core/schemas/observability-retention"

export interface StoredRetentionPolicy {
  readonly policy: ObservabilityRetention.Policy
  readonly configured: boolean
  readonly updatedAt: string | null
}

export type RetentionRow = typeof observabilityRetentionTable.$inferSelect

export type RetentionPolicyFields = Pick<RetentionRow, "applicationLogDays" | "traceSpanDays" | "auditTrailDays">

export function policyFromRow(row: RetentionPolicyFields | undefined): ObservabilityRetention.Policy {
  if (!row) return { ...ObservabilityRetention.DEFAULTS }
  return {
    applicationLogDays: row.applicationLogDays,
    traceSpanDays: row.traceSpanDays,
    auditTrailDays: Math.max(row.auditTrailDays, ObservabilityRetention.LIMITS.auditTrailMinDays),
  }
}

export async function loadRetentionPolicy(tenantId: string): Promise<StoredRetentionPolicy> {
  const [row] = await db()
    .select()
    .from(observabilityRetentionTable)
    .where(eq(observabilityRetentionTable.tenantId, tenantId))
    .limit(1)
  return {
    policy: policyFromRow(row),
    configured: row !== undefined,
    updatedAt: row ? row.updatedAt.toISOString() : null,
  }
}

export async function loadAllRetentionRows(): Promise<RetentionRow[]> {
  return db().select().from(observabilityRetentionTable)
}
