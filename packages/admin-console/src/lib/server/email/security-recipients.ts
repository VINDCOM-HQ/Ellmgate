import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { roleSubjectAssignmentTable, roleTable, userTable } from "#schema"
import { MailSettings } from "@vindcom/platform-core/schemas/mail-settings"
import { PermissionGate } from "#lib/server/permission-gate.ts"
import {
  matchedRoleIdsByUser,
  type RoleMatchAssignment,
  type RoleMatchRole,
  type RoleMatchUser,
} from "#lib/server/user-role-matches.ts"

export const SECURITY_RECIPIENT_PERMISSION = "manage_security"

export type SecurityRecipient = {
  readonly id: string
  readonly displayName: string
  readonly email: string
}

export type RecipientUser = RoleMatchUser & {
  readonly email: string
  readonly displayName: string
  readonly enabled: boolean
  readonly suspendedAt: Date | null
  readonly isGuest: boolean
}

function holdsSecurityPermission(roles: readonly RoleMatchRole[]): boolean {
  const flags = PermissionGate.mergedFlags(roles.map((role) => ({ permissions: role.permissions ?? {} })))
  return PermissionGate.verdict(flags, [SECURITY_RECIPIENT_PERMISSION]) === "allowed"
}

export function securityRecipientsOf(
  users: readonly RecipientUser[],
  roles: readonly RoleMatchRole[],
  assignments: readonly RoleMatchAssignment[],
): SecurityRecipient[] {
  const matched = matchedRoleIdsByUser(users, roles, assignments)
  const byId = new Map(roles.map((role) => [role.id, role]))
  return users
    .filter((user) => user.enabled && user.suspendedAt === null && !user.isGuest)
    .filter((user) => MailSettings.Address.safeParse(user.email).success)
    .filter((user) => holdsSecurityPermission((matched.get(user.id) ?? []).flatMap((roleId) => byId.get(roleId) ?? [])))
    .map((user) => ({ id: user.id, displayName: user.displayName, email: user.email }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName) || a.id.localeCompare(b.id))
}

export async function loadSecurityRecipients(tenantId: string): Promise<SecurityRecipient[]> {
  const [users, roles, assignments] = await Promise.all([
    db()
      .select({
        id: userTable.id,
        idpUserId: userTable.idpUserId,
        idpGroupsSnapshot: userTable.idpGroupsSnapshot,
        isOwner: userTable.isOwner,
        email: userTable.email,
        displayName: userTable.displayName,
        enabled: userTable.enabled,
        suspendedAt: userTable.suspendedAt,
        isGuest: userTable.isGuest,
      })
      .from(userTable)
      .where(eq(userTable.tenantId, tenantId)),
    db()
      .select({
        id: roleTable.id,
        applicability: roleTable.applicability,
        idpGroupIds: roleTable.idpGroupIds,
        entraGroupIds: roleTable.entraGroupIds,
        permissions: roleTable.permissions,
      })
      .from(roleTable)
      .where(eq(roleTable.tenantId, tenantId)),
    db()
      .select({ roleId: roleSubjectAssignmentTable.roleId, subjectId: roleSubjectAssignmentTable.subjectId })
      .from(roleSubjectAssignmentTable)
      .where(and(eq(roleSubjectAssignmentTable.tenantId, tenantId), eq(roleSubjectAssignmentTable.status, "active"))),
  ])
  return securityRecipientsOf(
    users,
    roles.map((role) => ({ ...role, permissions: (role.permissions ?? {}) as Record<string, unknown> })),
    assignments,
  )
}

export async function securityRecipientAddresses(tenantId: string, userIds: readonly string[]): Promise<string[]> {
  const wanted = new Set(userIds)
  const addresses = (await loadSecurityRecipients(tenantId))
    .filter((recipient) => wanted.has(recipient.id))
    .map((recipient) => recipient.email)
  return [...new Set(addresses)]
}
