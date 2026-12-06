import { and, eq, inArray, isNull, gt, or, sql } from "drizzle-orm"
import { db } from "#db"
import { tokenUsageEventTable, userDepartmentMembershipTable } from "#schema"
import { ApiError } from "#lib/server/api-utils.ts"
import type { AuthContext } from "#lib/server/auth.ts"
import {
  assertDepartmentInTenant,
  departmentScopeConflict,
  departmentScopeNotConfigured,
  getMergedPermissions,
  type MergedPermissions,
} from "#lib/server/department-auth.ts"
import { getDepartmentSubtreeIds } from "#lib/server/department-utils.ts"

export const SESSION_ACTIVITY_PERMISSIONS = [
  "view_observability_dashboards",
  "view_all_usage",
  "view_department_usage",
] as const

const ENTERPRISE_WIDE_FLAGS = ["view_all_usage", "manage_departments"] as const
const ENTERPRISE_METADATA_FLAGS = [
  "view_observability_dashboards",
  "view_operational_logs",
  "view_observability_content",
] as const

export type ObservabilityScopeDecision =
  | { kind: "enterprise" }
  | { kind: "department"; departmentId: string }
  | { kind: "denied"; reason: "department_scope_not_configured" | "department_scope_conflict" | "forbidden" }

export function decideObservabilityScope(perms: MergedPermissions): ObservabilityScopeDecision {
  if (ENTERPRISE_WIDE_FLAGS.some((flag) => perms.flags[flag])) return { kind: "enterprise" }
  if (perms.departmentScopeConflict) return { kind: "denied", reason: "department_scope_conflict" }
  if (perms.departmentScopeId) return { kind: "department", departmentId: perms.departmentScopeId }
  if (ENTERPRISE_METADATA_FLAGS.some((flag) => perms.flags[flag])) return { kind: "enterprise" }
  if (perms.flags.view_department_usage) return { kind: "denied", reason: "department_scope_not_configured" }
  return { kind: "denied", reason: "forbidden" }
}

export function canViewObservabilityContent(perms: MergedPermissions): boolean {
  return perms.flags.view_observability_content === true
}

export interface ObservabilityAccess {
  allowedDepartmentIds: string[] | null
  canViewContent: boolean
}

export async function resolveObservabilityAccess(auth: AuthContext): Promise<ObservabilityAccess> {
  const perms = await getMergedPermissions(auth)
  const decision = decideObservabilityScope(perms)
  if (decision.kind === "denied") {
    if (decision.reason === "department_scope_conflict") throw departmentScopeConflict()
    throw decision.reason === "department_scope_not_configured"
      ? departmentScopeNotConfigured()
      : new ApiError(403, "Insufficient permissions", "forbidden")
  }
  const canViewContent = canViewObservabilityContent(perms)
  if (decision.kind === "enterprise") return { allowedDepartmentIds: null, canViewContent }
  await assertDepartmentInTenant(auth.tenantId, decision.departmentId)
  const allowedDepartmentIds = await getDepartmentSubtreeIds(auth.tenantId, decision.departmentId)
  return { allowedDepartmentIds, canViewContent }
}

export function usageDepartmentCondition(allowedDepartmentIds: string[] | null) {
  if (!allowedDepartmentIds) return undefined
  if (allowedDepartmentIds.length === 0) return sql`false`
  return inArray(tokenUsageEventTable.departmentId, allowedDepartmentIds)
}

export async function listUserIdsInDepartments(tenantId: string, allowedDepartmentIds: string[]): Promise<string[]> {
  if (allowedDepartmentIds.length === 0) return []
  const rows = await db()
    .selectDistinct({ userId: userDepartmentMembershipTable.userId })
    .from(userDepartmentMembershipTable)
    .where(
      and(
        eq(userDepartmentMembershipTable.tenantId, tenantId),
        inArray(userDepartmentMembershipTable.departmentId, allowedDepartmentIds),
        or(
          isNull(userDepartmentMembershipTable.effectiveTo),
          gt(userDepartmentMembershipTable.effectiveTo, new Date()),
        ),
      ),
    )
  return rows.map((row) => row.userId)
}

const SAFE_AUDIT_DETAIL_KEYS = [
  "sessionId",
  "llmToolCallCount",
  "model",
  "outcome",
  "status",
  "statusCode",
  "latencyMs",
  "inputTokens",
  "outputTokens",
  "toolName",
  "usageSource",
] as const

export function projectAuditDetailsForMetadata(details: unknown): Record<string, unknown> | null {
  if (!details || typeof details !== "object" || Array.isArray(details)) return null
  const record = details as Record<string, unknown>
  const entries = SAFE_AUDIT_DETAIL_KEYS.filter((key) => key in record).map((key) => [key, record[key]] as const)
  const eventDetails = record.eventDetails
  const nestedSessionId =
    eventDetails && typeof eventDetails === "object" && !Array.isArray(eventDetails)
      ? (eventDetails as Record<string, unknown>).sessionId
      : undefined
  const projected = Object.fromEntries(entries)
  return typeof nestedSessionId === "string"
    ? { ...projected, eventDetails: { sessionId: nestedSessionId } }
    : projected
}

export interface ObservabilityEvidenceAccess {
  canViewLogs: boolean
  canViewFullAudit: boolean
}

export function decideObservabilityEvidenceAccess(
  perms: MergedPermissions,
  auditTrailLicensed: boolean,
): ObservabilityEvidenceAccess {
  return {
    canViewLogs: perms.flags.view_operational_logs === true,
    canViewFullAudit: auditTrailLicensed && perms.flags.view_audit_trail === true,
  }
}

export function projectAuditRowForMetadata<T extends { details: unknown }>(
  row: T,
): Omit<T, "details" | "ipAddress"> & { details: Record<string, unknown> | null; ipAddress: null } {
  const { details, ...rest } = row
  const withoutIp = Object.fromEntries(Object.entries(rest).filter(([key]) => key !== "ipAddress")) as Omit<
    T,
    "details" | "ipAddress"
  >
  return { ...withoutIp, details: projectAuditDetailsForMetadata(details), ipAddress: null }
}

export function presentAuditRows<T extends { details: unknown }>(rows: readonly T[], canViewFullAudit: boolean) {
  return canViewFullAudit ? [...rows] : rows.map((row) => projectAuditRowForMetadata(row))
}
