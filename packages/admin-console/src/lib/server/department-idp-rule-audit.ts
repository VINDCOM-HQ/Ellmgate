import { db } from "#db"
import { auditTrailTable } from "#schema"
import { reportAuditWriteFailure, signAuditRow } from "#lib/server/audit-signing.ts"

const SYSTEM_ACTOR_ID = "00000000-0000-0000-0000-000000000000"
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type DepartmentIdpRuleAuditAction =
  | "department_idp_rule_assigned"
  | "department_idp_rule_revoked"
  | "department_idp_rule_kept"
  | "department_idp_rule_failed"

export type DepartmentIdpRuleAuditEntry = {
  readonly tenantId: string
  readonly userId: string
  readonly action: DepartmentIdpRuleAuditAction
  readonly departmentId: string | null
}

export function departmentIdpRuleAuditRow(entry: DepartmentIdpRuleAuditEntry) {
  return {
    tenantId: entry.tenantId,
    actorId: SYSTEM_ACTOR_ID,
    actorEmail: "identity-provider-rules",
    action: entry.action,
    resource: "user_department_membership",
    resourceId: UUID_PATTERN.test(entry.userId) ? entry.userId : undefined,
    details: { userId: entry.userId, departmentId: entry.departmentId, source: "idp_rule" },
    ipAddress: "system",
  }
}

export async function auditDepartmentIdpRule(entry: DepartmentIdpRuleAuditEntry): Promise<void> {
  try {
    await db()
      .insert(auditTrailTable)
      .values(await signAuditRow(departmentIdpRuleAuditRow(entry)))
  } catch (error) {
    reportAuditWriteFailure("department_idp_rule", entry.tenantId, error)
  }
}
