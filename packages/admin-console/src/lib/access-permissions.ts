export const USAGE_VIEW_PERMISSIONS = ["view_all_usage", "view_department_usage", "manage_departments"] as const

export const RESERVATION_HEALTH_PERMISSIONS = ["view_all_usage", "manage_departments"] as const

export const GATEWAY_BUDGET_READ_PERMISSIONS = [...RESERVATION_HEALTH_PERMISSIONS, "manage_usage"] as const

export function holdsAny(flags: Readonly<Record<string, boolean>>, permissions: readonly string[]): boolean {
  return permissions.some((permission) => flags[permission] === true)
}

export function canViewUsageAnalytics(flags: Record<string, boolean>): boolean {
  return USAGE_VIEW_PERMISSIONS.some((permission) => flags[permission] === true)
}

export const USER_DIRECTORY_PERMISSIONS = [
  "manage_users",
  "manage_role_assignments",
  "manage_admin_roles",
  "manage_roles",
  "manage_departments",
  "view_all_usage",
  "view_department_usage",
  "view_configuration",
] as const

export const ROLE_DIRECTORY_PERMISSIONS = [
  "manage_admin_roles",
  "manage_role_assignments",
  "manage_users",
  "manage_roles",
  "manage_policies",
  "manage_security",
  "manage_ai",
  "manage_usage",
  "manage_knowledge",
  "manage_departments",
  "view_all_usage",
  "view_configuration",
] as const

export const ROLE_WRITE_PERMISSIONS = ["manage_admin_roles", "manage_role_assignments"] as const

export const FLEET_VIEW_PERMISSIONS = ["view_fleet", "view_all_usage", "manage_devices"] as const

export const AUDIT_TRAIL_VIEW_PERMISSIONS = ["view_audit_trail"] as const

export function canViewAuditTrail(flags: Readonly<Record<string, boolean>>): boolean {
  return AUDIT_TRAIL_VIEW_PERMISSIONS.some((permission) => flags[permission] === true)
}

export const POLICY_VIEW_PERMISSIONS: readonly string[] = [
  ...new Set([...configurationReaders("security"), ...ROLE_DIRECTORY_PERMISSIONS]),
]

export const CONSOLE_CHANGE_RESTORE_PERMISSIONS = [
  "manage_ai",
  "manage_security",
  "manage_platform",
  "manage_departments",
  "manage_usage",
  "manage_admin_roles",
  "manage_role_assignments",
  "manage_observability_dashboards",
] as const

export const AUDIT_DESTINATION_VIEW_PERMISSIONS = ["manage_security", ...AUDIT_TRAIL_VIEW_PERMISSIONS] as const

export type ConfigurationArea = "security" | "devices" | "ai" | "platform" | "knowledge" | "usage"

export function configurationReaders(area: ConfigurationArea): readonly string[] {
  return [`manage_${area}`, "view_configuration"]
}

export function canManage(flags: Readonly<Record<string, boolean>>, area: ConfigurationArea): boolean {
  return flags[`manage_${area}`] === true
}

export function areaRequirement(area: ConfigurationArea, method: string): string | readonly string[] {
  return method === "GET" || method === "HEAD" ? configurationReaders(area) : `manage_${area}`
}
