import type { PolicyAction } from "./policy-actions"
import type { PolicyType } from "./policy-type"
import {
  CONTENT_FILTER_POLICY_TYPE,
  formatContentFilterSummary,
  isContentFilterType,
  type ContentFilterFormRule,
} from "./content-filter-form"
import {
  ATTACHMENT_POLICY_TYPE,
  defaultAttachmentForm,
  formatAttachmentSummary,
  isAttachmentType,
  type AttachmentForm,
} from "./attachment-policy"

export type IntentKind = "delete" | "write" | "read" | "network" | "env"

export interface PolicyRule {
  permission: string
  pattern: string
  action: PolicyAction
  intent?: IntentKind
  pathPattern?: string
  recursive?: boolean
  force?: boolean
  urlPattern?: string
  envPattern?: string
}

export interface Policy {
  id: string
  name: string
  type: string
  rules: PolicyRule[]
  roleIds: string[]
  userIds?: string[]
  priority: number
  enabled: boolean
}

export interface RoleSummary {
  id: string
  name: string
}

export interface PolicyForm {
  name: string
  type: Exclude<PolicyType, "tool_permission">
  rules: PolicyRule[]
  filterRules: ContentFilterFormRule[]
  attachment: AttachmentForm
  selectedRoleIds: string[]
  selectedUserIds: string[]
  priority: string
  enabled: boolean
}

export function defaultForm(): PolicyForm {
  return {
    name: "",
    type: "tool",
    rules: [],
    filterRules: [],
    attachment: defaultAttachmentForm(),
    selectedRoleIds: [],
    selectedUserIds: [],
    priority: "0",
    enabled: true,
  }
}

export function formatRuleSummary(rules: PolicyRule[], type?: string): string {
  if (type !== undefined && isContentFilterType(type)) return formatContentFilterSummary(rules)
  if (type !== undefined && isAttachmentType(type)) return formatAttachmentSummary(rules)
  if (!rules || rules.length === 0) return "No rules"
  const allow = rules.filter((r) => r.action === "allow").length
  const deny = rules.filter((r) => r.action === "deny").length
  const ask = rules.filter((r) => r.action === "ask").length
  const session = rules.filter((r) => r.action === "ask_allow_session").length
  const parts: string[] = []
  if (allow > 0) parts.push(`${allow} allow`)
  if (deny > 0) parts.push(`${deny} deny`)
  if (ask > 0) parts.push(`${ask} ask every time`)
  if (session > 0) parts.push(`${session} ask, allow for session`)
  return `${rules.length} rule${rules.length === 1 ? "" : "s"} (${parts.join(", ")})`
}

export const policyTypes = [
  { value: "tool", label: "Tool Access", description: "Control which tools agents can use" },
  { value: "file", label: "File Access", description: "Control file read/write permissions" },
  { value: "directory", label: "Directory Access", description: "Control directory access patterns" },
  { value: "model", label: "Model Usage", description: "Control which models can be used" },
  { value: "custom", label: "Custom", description: "Custom permission rules" },
  { value: CONTENT_FILTER_POLICY_TYPE, label: "Content Filter", description: "Block prompts that match a pattern" },
  {
    value: ATTACHMENT_POLICY_TYPE,
    label: "Attachments",
    description: "Allow or block file attachments and set size, count and type limits",
  },
] as const

export const SHELL_CATEGORIES = [
  { id: "file_delete", label: "File Deletion", description: "rm, Remove-Item, del, find -delete" },
  { id: "file_permission", label: "File Permissions", description: "chmod, chown, Set-Acl, icacls" },
  { id: "network_outbound", label: "Network Access", description: "curl, wget, ssh, Invoke-WebRequest" },
  { id: "network_listen", label: "Network Listen", description: "nc -l, http.server, New-NetTCPIPListener" },
  { id: "process_control", label: "Process Control", description: "kill, pkill, Stop-Process, taskkill" },
  { id: "package_install", label: "Package Install", description: "npm/pip/apt install, Install-Module" },
  { id: "system_admin", label: "System Admin", description: "systemctl, service, Start-Service, sc, schtasks" },
  {
    id: "privilege_escalation",
    label: "Privilege Escalation",
    description: "sudo, su, doas, runas, Start-Process -Verb RunAs",
  },
  { id: "arbitrary_code", label: "Arbitrary Code", description: "python -c, Invoke-Expression, perl -e" },
  { id: "container_exec", label: "Container Exec", description: "docker exec/run, kubectl exec" },
  { id: "git_destructive", label: "Git Destructive", description: "push --force, reset --hard, clean" },
  { id: "destructive_io", label: "Destructive I/O", description: "dd, mkfs, wipefs, Format-Volume, diskpart" },
  { id: "disk_write_bulk", label: "Bulk Disk Write", description: "tee overwrite, truncate" },
] as const

export const SHELL_TEMPLATES = [
  {
    id: "read_only",
    label: "Read-Only Mode",
    description: "Block filesystem modifications, installs, and destructive ops",
    categories: ["file_delete", "file_permission", "destructive_io", "disk_write_bulk", "package_install"],
  },
  {
    id: "block_destructive",
    label: "Block Destructive",
    description: "Block file deletion, destructive I/O, and git force operations",
    categories: ["file_delete", "destructive_io", "git_destructive", "disk_write_bulk"],
  },
  {
    id: "block_network",
    label: "Block Network",
    description: "Block all outbound network access and listening",
    categories: ["network_outbound", "network_listen"],
  },
  {
    id: "sandbox",
    label: "Sandbox Mode",
    description: "Maximum restriction — block destructive, network, admin, code exec",
    categories: [
      "file_delete",
      "network_outbound",
      "network_listen",
      "system_admin",
      "privilege_escalation",
      "arbitrary_code",
      "container_exec",
      "destructive_io",
      "disk_write_bulk",
    ],
  },
] as const

export const EDIT_TEMPLATES = [
  {
    id: "require_approval",
    label: "Require Approval for All Edits",
    description: "Every file modification requires explicit user approval — prevents unreviewed vibe coding",
    rule: { permission: "edit", pattern: "*", action: "ask" as const },
  },
  {
    id: "read_only",
    label: "Read-Only Agent",
    description: "Block all file modifications — agent can only read and analyze code",
    rule: { permission: "edit", pattern: "*", action: "deny" as const },
  },
] as const

export const SENSITIVE_FILE_PATTERNS = [
  { id: "env", label: ".env Files", pattern: "*.env", description: "Environment variables and secrets" },
  { id: "key", label: "Key Files", pattern: "*.key", description: "Private key material" },
  { id: "pem", label: "PEM/Certs", pattern: "*.pem", description: "Certificates and private keys" },
  { id: "sql", label: "SQL Files", pattern: "*.sql", description: "Database migrations and schemas" },
  { id: "lock", label: "Lock Files", pattern: "*.lock", description: "Package lock files (npm, yarn)" },
  { id: "github", label: "CI/CD", pattern: ".github/*", description: "GitHub Actions workflows" },
  { id: "docker", label: "Dockerfiles", pattern: "Dockerfile*", description: "Container build definitions" },
  { id: "config", label: "Config Files", pattern: "*.config.*", description: "Application config files" },
] as const

export const TOOL_ACCESS_CATEGORIES = [
  { id: "bash", label: "Shell Commands", description: "Run shell commands" },
  { id: "edit", label: "File Edits", description: "Write, patch, or otherwise modify files" },
  { id: "read", label: "File Reads", description: "Read file contents" },
  { id: "glob", label: "File Pattern Search", description: "Find files by glob pattern" },
  { id: "grep", label: "Content Search", description: "Search file contents by pattern" },
  { id: "list", label: "Directory Listing", description: "List directory contents" },
  { id: "webfetch", label: "Fetch URLs", description: "Fetch the contents of a URL" },
  { id: "websearch", label: "Web Search", description: "Search the web" },
  { id: "task", label: "Spawn Subagents", description: "Delegate work to a subagent" },
  { id: "skill", label: "Invoke Skills", description: "Run a packaged skill" },
  { id: "todoread", label: "Read Todo List", description: "Read the session's todo list" },
  { id: "todowrite", label: "Write Todo List", description: "Update the session's todo list" },
] as const

export type NestedPermission = Record<string, string | Record<string, string>>

export function nestedPermissionToRules(nested: NestedPermission | null | undefined): PolicyRule[] {
  if (!nested) return []
  const rules: PolicyRule[] = []
  for (const [permission, value] of Object.entries(nested)) {
    if (typeof value === "string") {
      rules.push({ permission, pattern: "*", action: value as PolicyRule["action"] })
      continue
    }
    for (const [pattern, action] of Object.entries(value)) {
      rules.push({ permission, pattern, action: action as PolicyRule["action"] })
    }
  }
  return rules
}

export function rulesToNestedPermission(rules: PolicyRule[]): NestedPermission {
  const nested: NestedPermission = {}
  for (const rule of rules) {
    if (rule.intent) continue
    const { permission, pattern, action } = rule
    if (!permission || !pattern || !action) continue
    const existing = nested[permission]
    const isObject = typeof existing === "object" && existing !== null
    if (isObject) {
      existing[pattern] = action
    } else if (pattern === "*") {
      nested[permission] = action
    } else {
      const map: Record<string, string> = {}
      if (existing !== undefined) map["*"] = existing
      map[pattern] = action
      nested[permission] = map
    }
  }
  return nested
}

export function policyTargetSummary(roleCount: number, userCount: number): string {
  if (roleCount === 0 && userCount === 0) return "No roles or users selected - policy applies to ALL users."
  const parts = [
    ...(roleCount > 0 ? [`${roleCount} selected role${roleCount === 1 ? "" : "s"}`] : []),
    ...(userCount > 0 ? [`${userCount} specific user${userCount === 1 ? "" : "s"}`] : []),
  ]
  return `Policy applies to ${parts.join(" and ")} only.`
}

export function formatPolicyTargets(
  roleIds: readonly string[],
  userIds: readonly string[],
  roles: readonly RoleSummary[],
): string {
  if (roleIds.length === 0 && userIds.length === 0) return "All users"
  const roleNames = roleIds.map((id) => roles.find((role) => role.id === id)?.name ?? id.slice(0, 8))
  const users = userIds.length > 0 ? [`${userIds.length} user${userIds.length === 1 ? "" : "s"}`] : []
  return [...roleNames, ...users].join(", ")
}
