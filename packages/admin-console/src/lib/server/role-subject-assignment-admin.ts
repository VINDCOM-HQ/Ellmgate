import { and, eq, inArray, sql } from "drizzle-orm"
import { db } from "#db"
import { roleSubjectAssignmentTable, userTable } from "#schema"
import { ApiError, validationError } from "./api-utils"
import { friendlyRoleError } from "#lib/role-form.ts"
import { isHiddenServiceAccount } from "./service-principal"
import { isIntegrationServiceUser } from "./integration-service-user"

export const ADMIN_CONSOLE_ASSIGNMENT_SOURCE = "admin_console"
export const MAX_ROLE_ASSIGNEES = 500

const SEEDED_ADMIN_ROLE_NAME = "Global Administrator"
const ASSIGNED_REASON = "assigned to the role in the admin console"
const REVOKED_REASON = "removed from the role in the admin console"

type AssignmentStatus = "active" | "revoked" | "suspended"

type Queryable = Pick<ReturnType<typeof db>, "select" | "insert" | "update">

export interface ExistingAssignment {
  readonly id: string
  readonly subjectId: string
  readonly status: AssignmentStatus
}

export interface AssignmentPlan {
  readonly insert: string[]
  readonly reactivate: string[]
  readonly revoke: string[]
  readonly unchanged: string[]
  readonly activeAfter: string[]
}

export interface AssignableSubject {
  readonly userId: string
  readonly subjectId: string
  readonly displayName: string
  readonly email: string
}

export interface AssignedUser {
  readonly id: string
  readonly displayName: string
  readonly email: string
}

export interface RoleAssignees {
  readonly users: AssignedUser[]
  readonly unmatchedSubjectCount: number
}

export function planSubjectAssignments(
  existing: readonly ExistingAssignment[],
  desiredSubjectIds: readonly string[],
): AssignmentPlan {
  const desired = [...new Set(desiredSubjectIds)]
  const desiredSet = new Set(desired)
  const bySubject = new Map(existing.map((row) => [row.subjectId, row]))

  const insert = desired.filter((subject) => !bySubject.has(subject))
  const reactivate = existing
    .filter((row) => row.status === "revoked" && desiredSet.has(row.subjectId))
    .map((row) => row.id)
  const revoke = existing
    .filter((row) => row.status !== "revoked" && !desiredSet.has(row.subjectId))
    .map((row) => row.id)
  const unchanged = existing
    .filter((row) => row.status === "active" && desiredSet.has(row.subjectId))
    .map((row) => row.subjectId)
  const activeAfter = desired.filter((subject) => bySubject.get(subject)?.status !== "suspended")

  return { insert, reactivate, revoke, unchanged, activeAfter }
}

export function userIsAssignable(user: {
  readonly enabled: boolean
  readonly suspendedAt: Date | null
  readonly idpUserId: string
  readonly authSource: string
}): boolean {
  if (!user.enabled || user.suspendedAt !== null) return false
  if (user.idpUserId.trim().length === 0) return false
  return !isIntegrationServiceUser(user) && !isHiddenServiceAccount(user)
}

export function isSeededAdminRole(role: { readonly isSystem: boolean; readonly name: string }): boolean {
  return role.isSystem && role.name === SEEDED_ADMIN_ROLE_NAME
}

export function adminRoleWouldLoseLastAssignment(
  role: { readonly isSystem: boolean; readonly name: string },
  activeBefore: readonly string[],
  activeAfter: readonly string[],
): boolean {
  return isSeededAdminRole(role) && activeBefore.length > 0 && activeAfter.length === 0
}

export async function resolveAssignableSubjects(
  executor: Queryable,
  tenantId: string,
  userIds: readonly string[],
): Promise<AssignableSubject[]> {
  const unique = [...new Set(userIds)]
  if (unique.length === 0) return []

  const rows = await executor
    .select({
      id: userTable.id,
      idpUserId: userTable.idpUserId,
      displayName: userTable.displayName,
      email: userTable.email,
      enabled: userTable.enabled,
      suspendedAt: userTable.suspendedAt,
      authSource: userTable.authSource,
    })
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), inArray(userTable.id, unique)))

  if (rows.length !== unique.length || !rows.every(userIsAssignable)) {
    throw validationError("assignedUserIds", friendlyRoleError("assigned_users_invalid"))
  }

  return rows.map((row) => ({
    userId: row.id,
    subjectId: row.idpUserId.trim(),
    displayName: row.displayName,
    email: row.email,
  }))
}

export async function loadRoleAssignmentRows(
  executor: Queryable,
  tenantId: string,
  roleId: string,
): Promise<ExistingAssignment[]> {
  return executor
    .select({
      id: roleSubjectAssignmentTable.id,
      subjectId: roleSubjectAssignmentTable.subjectId,
      status: roleSubjectAssignmentTable.status,
    })
    .from(roleSubjectAssignmentTable)
    .where(and(eq(roleSubjectAssignmentTable.tenantId, tenantId), eq(roleSubjectAssignmentTable.roleId, roleId)))
}

export function activeSubjectIds(rows: readonly ExistingAssignment[]): string[] {
  return rows.filter((row) => row.status === "active").map((row) => row.subjectId)
}

export async function applyAssignmentPlan(
  executor: Queryable,
  input: { tenantId: string; roleId: string; plan: AssignmentPlan; assignedBy: string },
): Promise<void> {
  const { tenantId, roleId, plan, assignedBy } = input
  const activeFields = {
    status: "active" as const,
    revokedAt: null,
    source: ADMIN_CONSOLE_ASSIGNMENT_SOURCE,
    assignedBy,
    reason: ASSIGNED_REASON,
  }

  if (plan.insert.length > 0) {
    await executor
      .insert(roleSubjectAssignmentTable)
      .values(plan.insert.map((subjectId) => ({ tenantId, roleId, subjectId, ...activeFields })))
      .onConflictDoUpdate({
        target: [roleSubjectAssignmentTable.roleId, roleSubjectAssignmentTable.subjectId],
        set: activeFields,
      })
  }

  if (plan.reactivate.length > 0) {
    await executor
      .update(roleSubjectAssignmentTable)
      .set(activeFields)
      .where(
        and(
          eq(roleSubjectAssignmentTable.tenantId, tenantId),
          eq(roleSubjectAssignmentTable.roleId, roleId),
          inArray(roleSubjectAssignmentTable.id, plan.reactivate),
        ),
      )
  }

  if (plan.revoke.length > 0) {
    await executor
      .update(roleSubjectAssignmentTable)
      .set({ status: "revoked", revokedAt: sql`now()`, assignedBy, reason: REVOKED_REASON })
      .where(
        and(
          eq(roleSubjectAssignmentTable.tenantId, tenantId),
          eq(roleSubjectAssignmentTable.roleId, roleId),
          inArray(roleSubjectAssignmentTable.id, plan.revoke),
        ),
      )
  }
}

export async function listRoleAssignees(tenantId: string, roleId: string): Promise<RoleAssignees> {
  const subjects = activeSubjectIds(await loadRoleAssignmentRows(db(), tenantId, roleId))
  if (subjects.length === 0) return { users: [], unmatchedSubjectCount: 0 }

  const users = await db()
    .select({
      id: userTable.id,
      idpUserId: userTable.idpUserId,
      displayName: userTable.displayName,
      email: userTable.email,
    })
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), inArray(userTable.idpUserId, subjects)))

  const matched = new Set(users.map((user) => user.idpUserId))
  return {
    users: users
      .map((user) => ({ id: user.id, displayName: user.displayName, email: user.email }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName)),
    unmatchedSubjectCount: subjects.filter((subject) => !matched.has(subject)).length,
  }
}

export async function countActiveAssigneesByRole(tenantId: string): Promise<Map<string, number>> {
  const rows = await db()
    .select({ roleId: roleSubjectAssignmentTable.roleId })
    .from(roleSubjectAssignmentTable)
    .where(and(eq(roleSubjectAssignmentTable.tenantId, tenantId), eq(roleSubjectAssignmentTable.status, "active")))
  const counts = new Map<string, number>()
  for (const row of rows) counts.set(row.roleId, (counts.get(row.roleId) ?? 0) + 1)
  return counts
}
