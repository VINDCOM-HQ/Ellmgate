export type RoleApplicability = "explicit_groups" | "explicit_subjects" | "tenant_default"

export interface RoleGroupMembership {
  idpGroupIds?: readonly string[] | null
  entraGroupIds?: readonly string[] | null
  applicability?: string | null
  permissions?: Readonly<Record<string, unknown>> | null
  assignedSubjectIds?: readonly string[] | null
}

export type RoleSubjectContext = {
  groups: ReadonlySet<string>
  subjectId?: string | null
}

export const PRIVILEGED_ROLE_PERMISSIONS = [
  "console_access",
  "manage_admin_roles",
  "manage_role_assignments",
  "manage_users",
  "manage_roles",
  "manage_policies",
  "manage_security",
  "manage_devices",
  "manage_ai",
  "manage_platform",
  "manage_knowledge",
  "manage_usage",
  "manage_models",
  "manage_departments",
  "manage_observability_dashboards",
] as const

export const REVIEWED_ACCESS_ROLE_PERMISSIONS = [
  "view_operational_logs",
  "view_observability_dashboards",
  "view_all_usage",
  "export_chargeback",
  "view_audit_trail",
  "view_fleet",
  "view_configuration",
  "view_observability_content",
] as const

export function roleGroupIds(role: RoleGroupMembership): readonly string[] {
  const idpGroupIds = role.idpGroupIds ?? []
  return idpGroupIds.length > 0 ? idpGroupIds : (role.entraGroupIds ?? [])
}

export function roleIsPrivileged(role: RoleGroupMembership): boolean {
  const permissions = role.permissions ?? {}
  return PRIVILEGED_ROLE_PERMISSIONS.some((permission) => permissions[permission] === true)
}

export function roleIsReviewedAccess(role: RoleGroupMembership): boolean {
  const permissions = role.permissions ?? {}
  return REVIEWED_ACCESS_ROLE_PERMISSIONS.some((permission) => permissions[permission] === true)
}

export function roleIsIneligibleForTenantDefault(role: RoleGroupMembership): boolean {
  return roleIsPrivileged(role) || roleIsReviewedAccess(role)
}

export function resolveRoleApplicability(role: RoleGroupMembership): RoleApplicability | "invalid" {
  const raw = role.applicability ?? "explicit_groups"
  if (raw === "explicit_groups") return "explicit_groups"
  if (raw === "explicit_subjects") return "explicit_subjects"
  if (raw === "tenant_default") return roleIsIneligibleForTenantDefault(role) ? "invalid" : "tenant_default"
  return "invalid"
}

function normalisedSubjectContext(context: RoleSubjectContext | ReadonlySet<string>): RoleSubjectContext {
  return context instanceof Set ? { groups: context, subjectId: null } : (context as RoleSubjectContext)
}

export function roleAppliesToSubject(
  role: RoleGroupMembership,
  context: RoleSubjectContext | ReadonlySet<string>,
): boolean {
  const { groups, subjectId } = normalisedSubjectContext(context)
  const applicability = resolveRoleApplicability(role)
  if (applicability === "invalid") return false
  if (applicability === "tenant_default") return true

  if (applicability === "explicit_subjects") {
    const assigned = role.assignedSubjectIds ?? []
    if (assigned.length === 0) return false
    if (typeof subjectId !== "string" || subjectId.trim().length === 0) return false
    return assigned.some((candidate) => typeof candidate === "string" && candidate === subjectId)
  }

  const groupIds = roleGroupIds(role)
  if (groupIds.length === 0) return false
  if (groups.size === 0) return false
  return groupIds.some((groupId) => typeof groupId === "string" && groupId.length > 0 && groups.has(groupId))
}

export function matchRolesForSubject<Role extends RoleGroupMembership>(
  roles: readonly Role[],
  context: RoleSubjectContext,
): Role[] {
  return roles.filter((role) => roleAppliesToSubject(role, context))
}

export function matchRolesForGroups<Role extends RoleGroupMembership>(
  roles: readonly Role[],
  userGroups: readonly string[],
  subjectId?: string | null,
): Role[] {
  const groups = new Set(userGroups)
  return roles.filter((role) => roleAppliesToSubject(role, { groups, subjectId: subjectId ?? null }))
}
