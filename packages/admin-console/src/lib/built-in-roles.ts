import { CONSOLE_PERMISSION_KEYS, holdsConsolePermission } from "./role-permission-catalogue"

export type BuiltInRoleKind = "administrator" | "end_user"

export type BuiltInRoleApplicability = "explicit_groups" | "tenant_default"

export interface BuiltInRoleDefinition {
  readonly name: string
  readonly description: string
  readonly kind: BuiltInRoleKind
  readonly applicability: BuiltInRoleApplicability
  readonly permissions: Readonly<Record<string, true>>
  readonly enterpriseSurfaces: boolean
}

const CONTENT_PERMISSION = "view_observability_content"

const flags = (...keys: readonly string[]): Readonly<Record<string, true>> =>
  Object.fromEntries(keys.map((key) => [key, true as const]))

export const GLOBAL_ADMINISTRATOR = "Global Administrator"
export const USER_ROLE = "User"
export const DEVELOPER_ROLE = "Developer"

export const VIEW_PERMISSIONS: readonly string[] = [
  "view_configuration",
  "view_all_usage",
  "view_department_usage",
  "view_fleet",
  "view_audit_trail",
  "view_operational_logs",
  "view_observability_dashboards",
]

const administrator = (
  name: string,
  description: string,
  keys: readonly string[],
  enterpriseSurfaces = false,
): BuiltInRoleDefinition => ({
  name,
  description,
  kind: "administrator",
  applicability: "explicit_groups",
  permissions: flags("console_access", ...keys),
  enterpriseSurfaces,
})

export const BUILT_IN_ROLES: readonly BuiltInRoleDefinition[] = [
  administrator(
    GLOBAL_ADMINISTRATOR,
    "Full control of the console, including who holds administrator roles. Cannot read conversation content.",
    CONSOLE_PERMISSION_KEYS.filter((key) => key !== CONTENT_PERMISSION && key !== "console_access"),
  ),
  administrator(
    "Security Administrator",
    "Manages policies, sandbox policies, security settings, Advisor, threat feeds and Shadow AI discovery, and reads the audit trail.",
    ["manage_security", "manage_policies", "view_audit_trail"],
  ),
  administrator(
    "User Administrator",
    "Manages users and departments and assigns end-user roles. Cannot assign administrator roles.",
    ["manage_users", "manage_role_assignments", "manage_departments", "manage_roles"],
  ),
  administrator("Device Administrator", "Manages device enrolment, enrolled devices, user keys and the agent fleet.", [
    "manage_devices",
    "view_fleet",
  ]),
  administrator(
    "AI Administrator",
    "Manages models, personas, instructions, MCP servers, plugins, web search, integration keys, bot hosts and evaluations.",
    ["manage_ai"],
  ),
  administrator(
    "Usage & Billing Administrator",
    "Manages token limits, budgets, quotas and departments, and reads and exports usage for chargeback.",
    ["manage_usage", "manage_departments", "view_all_usage", "view_department_usage", "export_chargeback"],
  ),
  administrator(
    "Knowledge Administrator",
    "Administers the Enterprise knowledge wiki. Its pages need an Enterprise licence.",
    ["manage_knowledge"],
    true,
  ),
  administrator(
    "Global Reader",
    "Reads every console page without changing anything. Cannot read conversation content.",
    VIEW_PERMISSIONS,
  ),
  administrator(
    "Audit Reader",
    "Reads the audit trail and operational logs only.",
    ["view_audit_trail", "view_operational_logs"],
    true,
  ),
  {
    name: USER_ROLE,
    description: "Everyone in the organisation. Signs in to Ellmgate apps only.",
    kind: "end_user",
    applicability: "tenant_default",
    permissions: {},
    enterpriseSurfaces: false,
  },
  {
    name: DEVELOPER_ROLE,
    description: "Uses Ellmgate apps with tools. Has no access to the management console.",
    kind: "end_user",
    applicability: "tenant_default",
    permissions: flags("use_agent", "use_tools"),
    enterpriseSurfaces: false,
  },
]

const BY_NAME: ReadonlyMap<string, BuiltInRoleDefinition> = new Map(BUILT_IN_ROLES.map((role) => [role.name, role]))

export function builtInRole(name: string): BuiltInRoleDefinition | undefined {
  return BY_NAME.get(name)
}

export function builtInRoleDescription(role: { readonly isSystem: boolean; readonly name: string }): string | null {
  return role.isSystem ? (BY_NAME.get(role.name)?.description ?? null) : null
}

export function isGlobalAdministratorRole(role: { readonly isSystem: boolean; readonly name: string }): boolean {
  return role.isSystem && role.name === GLOBAL_ADMINISTRATOR
}

export function isAdministrativeRole(permissions: Readonly<Record<string, unknown>> | null | undefined): boolean {
  return holdsConsolePermission(permissions ?? {})
}

export const GLOBAL_ADMINISTRATOR_PERMISSIONS: Readonly<Record<string, true>> =
  builtInRole(GLOBAL_ADMINISTRATOR)?.permissions ?? {}
