import type { PolicyAction } from "./policy-actions"
import type { PolicyBlock } from "@vindcom/platform-core/schemas/policy-block"
import type { PolicyCapabilities } from "@vindcom/platform-core/schemas/policy-capabilities"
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
  ruleId?: string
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
  controls?: PolicyCapabilities.PolicyControl[]
  onBlock?: PolicyBlock.OnBlock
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
  controls: PolicyCapabilities.PolicyControl[]
  onBlock: PolicyBlock.OnBlock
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
    controls: [],
    onBlock: "inherit",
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
