export type PermissionGroupId = "sign_in" | "identity" | "configuration" | "usage" | "operations"

export interface PermissionGroupDefinition {
  readonly id: PermissionGroupId
  readonly label: string
}

export interface PermissionFlagDefinition {
  readonly key: string
  readonly label: string
  readonly description: string
  readonly group: PermissionGroupId
  readonly enterprise: boolean
}

export const PERMISSION_GROUPS: readonly PermissionGroupDefinition[] = [
  { id: "sign_in", label: "Console sign-in" },
  { id: "identity", label: "Identity & access" },
  { id: "configuration", label: "Configuration" },
  { id: "usage", label: "Usage & departments" },
  { id: "operations", label: "Operations & observability" },
]

const flag = (
  key: string,
  group: PermissionGroupId,
  label: string,
  description: string,
  enterprise = false,
): PermissionFlagDefinition => ({ key, group, label, description, enterprise })

export const PERMISSION_FLAGS: readonly PermissionFlagDefinition[] = [
  flag(
    "console_access",
    "sign_in",
    "Sign in to the management console",
    "Can sign in to this admin console. Without it, every other console permission is ignored and the person only signs in to Ellmgate apps.",
  ),
  flag(
    "manage_admin_roles",
    "identity",
    "Manage administrator roles",
    "Can create, change, assign and remove roles that carry console permissions, including the built-in administrator roles.",
  ),
  flag(
    "manage_role_assignments",
    "identity",
    "Assign end-user roles",
    "Can create end-user roles and assign them to people. Cannot touch roles that carry console permissions.",
  ),
  flag(
    "manage_users",
    "identity",
    "Manage users",
    "Can add, change, suspend and remove users, reset local passwords and set their departments.",
  ),
  flag(
    "manage_roles",
    "identity",
    "Manage roles",
    "Can see roles and the user directory to help set up who gets which access.",
  ),
  flag(
    "manage_policies",
    "identity",
    "Manage policies",
    "Can see roles while working on tool, file and content policies.",
  ),
  flag(
    "manage_security",
    "configuration",
    "Manage security",
    "Can change policies, sandbox policies, security settings, Advisor, threat feeds and Shadow AI discovery.",
  ),
  flag(
    "manage_devices",
    "configuration",
    "Manage devices",
    "Can create enrolment tokens, manage enrolled devices and user keys, and revoke, restore or clean up agents.",
  ),
  flag(
    "manage_ai",
    "configuration",
    "Manage AI configuration",
    "Can change models and pricing, personas, instructions, language and style, commands, skills, AGENTS.md, MCP servers, plugins, web search, integration keys, bot hosts and evaluations.",
  ),
  flag(
    "manage_platform",
    "configuration",
    "Manage the platform",
    "Can change the licence, identity provider, encryption and signing keys, settings, config packs and session export settings.",
  ),
  flag(
    "manage_knowledge",
    "configuration",
    "Manage Enterprise wiki knowledge",
    "Can administer the Enterprise knowledge wiki: review, audit, policies and operations.",
    true,
  ),
  flag(
    "view_configuration",
    "configuration",
    "View configuration",
    "Can open every configuration page read-only, without changing anything.",
  ),
  flag(
    "manage_usage",
    "usage",
    "Manage usage limits",
    "Can create and change token limits, gateway budgets and quotas.",
  ),
  flag(
    "manage_departments",
    "usage",
    "Manage departments",
    "Can create and change departments, their members and their usage limits.",
  ),
  flag("view_all_usage", "usage", "View all usage", "Can see token usage and cost for the whole organisation."),
  flag(
    "view_department_usage",
    "usage",
    "View department usage",
    "Can see token usage and cost for their own department only.",
  ),
  flag(
    "export_chargeback",
    "usage",
    "Export chargeback reports",
    "Can download usage cost reports for billing departments back.",
  ),
  flag(
    "view_fleet",
    "operations",
    "View the agent fleet",
    "Can see which agents are running, their versions and when they last checked in.",
  ),
  flag(
    "view_audit_trail",
    "operations",
    "View the audit trail",
    "Can read the tamper-evident record of agent, gateway and console actions.",
    true,
  ),
  flag(
    "view_operational_logs",
    "operations",
    "View operational logs",
    "Can search service logs from the console and gateway.",
    true,
  ),
  flag(
    "view_observability_dashboards",
    "operations",
    "View observability dashboards",
    "Can see session activity dashboards and alert status.",
    true,
  ),
  flag(
    "manage_observability_dashboards",
    "operations",
    "Manage dashboards and alerts",
    "Can create and change dashboards, alert rules and log exports.",
    true,
  ),
  flag(
    "view_observability_content",
    "operations",
    "View conversation content",
    "Can open the prompts and replies inside observed sessions, not just their metrics. No built-in role holds it.",
    true,
  ),
]

const KNOWN_FLAG_KEYS: ReadonlySet<string> = new Set(PERMISSION_FLAGS.map((definition) => definition.key))

export const CONSOLE_PERMISSION_KEYS: readonly string[] = PERMISSION_FLAGS.map((definition) => definition.key)

export function permissionFlagsInGroup(group: PermissionGroupId): readonly PermissionFlagDefinition[] {
  return PERMISSION_FLAGS.filter((definition) => definition.group === group)
}

export function isCataloguedFlag(key: string): boolean {
  return KNOWN_FLAG_KEYS.has(key)
}

export function permissionFlagLabel(key: string): string {
  return PERMISSION_FLAGS.find((definition) => definition.key === key)?.label ?? key.replaceAll("_", " ")
}

export function holdsConsolePermission(permissions: Readonly<Record<string, unknown>>): boolean {
  return CONSOLE_PERMISSION_KEYS.some((key) => permissions[key] === true)
}

export const TENANT_DEFAULT_CONSOLE_PERMISSIONS: readonly string[] = ["view_department_usage"]

export function requiresConsoleAccess(key: string): boolean {
  return KNOWN_FLAG_KEYS.has(key)
}

export function effectiveConsoleFlags<T>(flags: Readonly<Record<string, T>>): Record<string, T> {
  if (flags.console_access === true) return { ...flags }
  return Object.fromEntries(Object.entries(flags).filter(([key]) => !KNOWN_FLAG_KEYS.has(key)))
}
