import { and, eq, inArray, isNull } from "drizzle-orm"
import { db, withSystemRlsBypass, withTenantDbTransaction } from "#db"
import { auditTrailTable, policyPriorityRenumberingTable } from "#schema"
import { signAuditRow } from "#lib/server/audit-signing.ts"
import { logger } from "#lib/server/server-logger.ts"

export const RENUMBERING_MIGRATION = "0298_policy_priority_order"

const SYSTEM_ACTOR_ID = "00000000-0000-0000-0000-000000000000"

export type Renumbered = {
  readonly id: string
  readonly tenantId: string
  readonly policyId: string
  readonly fromPriority: number
  readonly toPriority: number
}

export type RenumberingAuditRuntime = {
  readonly pending: () => Promise<readonly Renumbered[]>
  readonly inTenant: <T>(tenantId: string, work: () => Promise<T>) => Promise<T>
  readonly audit: (tenantId: string, renumbered: readonly Renumbered[]) => Promise<void>
  readonly markAudited: (tenantId: string, ids: readonly string[]) => Promise<void>
}

export function renumberingAuditRow(tenantId: string, renumbered: readonly Renumbered[]) {
  return {
    tenantId,
    actorId: SYSTEM_ACTOR_ID,
    actorEmail: "console-upgrade",
    action: "policy.priorities_renumbered",
    resource: "policies",
    details: {
      migration: RENUMBERING_MIGRATION,
      reason: "Each tool access policy now has its own priority; ties were renumbered keeping the order they were applied in",
      renumbered: renumbered.map((entry) => ({
        policyId: entry.policyId,
        from: entry.fromPriority,
        to: entry.toPriority,
      })),
    },
    ipAddress: "system",
  }
}

const defaultRuntime: RenumberingAuditRuntime = {
  pending: () =>
    withSystemRlsBypass((tx) =>
      tx
        .select({
          id: policyPriorityRenumberingTable.id,
          tenantId: policyPriorityRenumberingTable.tenantId,
          policyId: policyPriorityRenumberingTable.policyId,
          fromPriority: policyPriorityRenumberingTable.fromPriority,
          toPriority: policyPriorityRenumberingTable.toPriority,
        })
        .from(policyPriorityRenumberingTable)
        .where(isNull(policyPriorityRenumberingTable.auditedAt)),
    ),
  inTenant: (tenantId, work) => withTenantDbTransaction(tenantId, () => work()),
  audit: async (tenantId, renumbered) => {
    await db().insert(auditTrailTable).values(await signAuditRow(renumberingAuditRow(tenantId, renumbered)))
  },
  markAudited: async (tenantId, ids) => {
    await db()
      .update(policyPriorityRenumberingTable)
      .set({ auditedAt: new Date() })
      .where(
        and(
          eq(policyPriorityRenumberingTable.tenantId, tenantId),
          inArray(policyPriorityRenumberingTable.id, [...ids]),
          isNull(policyPriorityRenumberingTable.auditedAt),
        ),
      )
  },
}

function byTenant(rows: readonly Renumbered[]): ReadonlyMap<string, readonly Renumbered[]> {
  return rows.reduce<ReadonlyMap<string, readonly Renumbered[]>>(
    (groups, row) => new Map([...groups, [row.tenantId, [...(groups.get(row.tenantId) ?? []), row]]]),
    new Map(),
  )
}

export async function auditPolicyPriorityRenumbering(runtime: RenumberingAuditRuntime = defaultRuntime): Promise<void> {
  const pending = await runtime.pending()
  for (const [tenantId, renumbered] of byTenant(pending)) {
    try {
      await runtime.inTenant(tenantId, async () => {
        await runtime.audit(tenantId, renumbered)
        await runtime.markAudited(tenantId, renumbered.map((row) => row.id))
      })
      logger.info("policy priority renumbering audited", { tenantId, policies: renumbered.length })
    } catch (error) {
      logger.error("policy priority renumbering could not be audited; it will be retried at the next start", {
        tenantId,
        errorName: error instanceof Error ? error.name : typeof error,
      })
    }
  }
}
