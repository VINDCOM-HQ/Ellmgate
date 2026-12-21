import { HARNESS_AUDIT_LABELS, isHarnessAuditAction } from "#lib/harness-audit-actions.ts"
export interface AuditActorView {
  id: string | null
  label: string
}

export interface AuditActivityEntry {
  id: string
  actorId: string
  actorEmail?: string | null
  actor?: AuditActorView
  action: string
  resource: string
  resourceId?: string | null
  details?: Record<string, unknown> | null
  ipAddress?: string | null
  createdAt: string
}

export type AuditVisualKind = "auth" | "create" | "update" | "delete" | "read" | "security" | "chat" | "default"

const RESOURCE_LABELS: Record<string, string> = {
  auth: "authentication",
  models: "model",
  policies: "policy",
  roles: "role",
  users: "user",
  agents: "agent",
  personas: "persona",
  plugins: "plugin",
  skills: "skill",
  commands: "command",
  "mcp-servers": "MCP server",
  "token-limits": "token limit",
  token_limit: "token limit",
  "sandbox-policies": "sandbox policy",
  elevated_execution_entry: "elevated execution entry",
  tenant: "tenant settings",
  "config-packs": "config pack",
  "config-lists": "config list",
  enrollment: "enrollment token",
  "integration-access-keys": "integration access key",
  llm_chat: "chat request",
  gateway_session_crypto: "session encryption",
  gateway_usage_provisional: "usage accounting entry",
  observability_session: "observability session",
  provider_credentials: "provider credentials",
}

const AUTH_TITLES: Record<string, string> = {
  login: "Signed in to admin console",
  logout: "Signed out",
  refresh: "Refreshed session",
  auth_failure: "Sign-in attempt failed",
}

const CRUD_VERBS: Record<string, string> = {
  create: "Created",
  update: "Updated",
  delete: "Deleted",
  get: "Viewed",
}

function auditPath(entry: AuditActivityEntry): string | undefined {
  const path = entry.details?.path
  return typeof path === "string" ? path : undefined
}

function labelFromPath(path: string): string | undefined {
  const segments = path.split("/").filter(Boolean)
  const last = segments.at(-1)
  const secondLast = segments.at(-2)

  if (last === "signing-secret" && secondLast === "tenant") {
    return "config signing secret"
  }
  if (last === "download" && segments.includes("enrollment")) {
    return "enrollment package"
  }
  if (last === "export" && segments.includes("config-packs")) {
    return "config pack export"
  }
  if (last === "import" && segments.includes("config-packs")) {
    return "config pack import"
  }
  if (last === "bootstrap" || last === "config") {
    return `agent ${last}`
  }

  return undefined
}

function resourceLabel(resource: string): string {
  return RESOURCE_LABELS[resource] ?? resource.replace(/-/g, " ")
}

function gatewaySessionCryptoTitle(action: string): string | undefined {
  if (!action.startsWith("gateway.session_crypto.")) return undefined
  const verb = action.slice("gateway.session_crypto.".length)
  const labels: Record<string, string> = {
    scan: "Scanned sealed chat content",
    purge: "Purged unreadable chat sessions",
    reseal_title: "Re-sealed session title",
  }
  return labels[verb] ?? "Session encryption operation"
}

function gatewayChatTitle(action: string): string | undefined {
  if (!action.startsWith("gateway.chat.")) return undefined
  const outcome = action.slice("gateway.chat.".length)
  const labels: Record<string, string> = {
    success: "Completed chat request",
    cancelled: "Cancelled chat request",
    error: "Chat request failed",
    policy_denied: "Chat blocked by policy",
    quota_exceeded: "Chat blocked by quota",
  }
  return labels[outcome] ?? "Chat request"
}

const TOOL_APPROVAL_PREFIX = "gateway.tool_approval."

const TOOL_APPROVAL_TITLES: Readonly<Record<string, string>> = {
  covered_by_session: "Tool call ran under a session approval",
  allowed_once: "Tool call approved once",
  allowed_for_session: "Tool call approved for the session",
  denied: "Tool call denied by the person asked",
  timed_out: "Tool approval timed out unanswered",
  abandoned: "Tool approval abandoned when the chat closed",
  unavailable: "Tool call refused: approval needs a client that can ask",
  policy_denied: "Tool call blocked by organisation policy",
  repeated_block: "Chat paused after repeated organisation policy blocks",
  policy_hold_acknowledged: "Paused chat resumed by the person",
  block_count_unavailable: "Session block limit not applying: block counter unavailable",
}

const ACTION_TITLES: Readonly<Record<string, string>> = {
  "oidc.token_grant": "Tokens issued to a client",
  "session_export.gateway_view": "Shared chat audience viewed in the web app",
  "session_export.gateway_update": "Shared chat audience changed in the web app",
  "gateway.session.download": "Chat downloaded from the web app",
  "gateway.session.delete": "Chat deleted in the web app",
  "audit_trail.fingerprint_key_rotated": "Audit fingerprint key rotated",
  "audit_trail.fingerprint_lookup": "Audit fingerprints computed for a lookup",
  "gateway.audit.dropped": "Gateway audit events dropped before recording",
  "agent.audit.chain_break": "Device audit record chain broken",
  "agent.audit.key_changed": "Device audit signing key changed",
  "agent.audit.record_invalid": "Device audit record failed verification",
  "agent.audit.report_gap": "Device OS log report does not continue the chain",
  "agent.audit.report_unverified": "Device OS log report was not signed by the device key",
  "agent.audit.os_log_report": "Device reported audit records kept in its OS log",
}

const DEVICE_AUDIT_SECURITY_ACTIONS: ReadonlySet<string> = new Set([
  "agent.audit.chain_break",
  "agent.audit.key_changed",
  "agent.audit.record_invalid",
  "agent.audit.report_gap",
  "agent.audit.report_unverified",
])

export function auditActionLabel(action: string): string | undefined {
  const exact = ACTION_TITLES[action] ?? HARNESS_AUDIT_LABELS[action]
  if (exact) return exact
  if (!action.startsWith(TOOL_APPROVAL_PREFIX)) return undefined
  return TOOL_APPROVAL_TITLES[action.slice(TOOL_APPROVAL_PREFIX.length)] ?? "Tool approval"
}

function agentActionTitle(action: string): string | undefined {
  if (!action.startsWith("agent.")) return undefined
  const parts = action.split(".")
  if (parts.length < 3) return undefined
  const category = parts[1]
  const verb = parts[2]
  if (category === "policy" && verb === "denied") return "Agent policy denied an action"
  if (category === "mcp" && verb === "secret") return "Agent accessed MCP secret"
  return `Agent ${category} ${verb}`
}

export function formatAuditTitle(entry: AuditActivityEntry): string {
  const authTitle = AUTH_TITLES[entry.action]
  if (authTitle) return authTitle

  const cryptoTitle = gatewaySessionCryptoTitle(entry.action)
  if (cryptoTitle) return cryptoTitle

  const chatTitle = gatewayChatTitle(entry.action)
  if (chatTitle) return chatTitle

  const actionLabel = auditActionLabel(entry.action)
  if (actionLabel) return actionLabel

  if (entry.action === "gateway.usage_provisional.dead_lettered") {
    return "Usage accounting entry needs review"
  }

  const agentTitle = agentActionTitle(entry.action)
  if (agentTitle) return agentTitle

  if (entry.action === "decrypt" && entry.resource === "provider_credentials") {
    return "Accessed provider credentials"
  }

  if (entry.action === "gateway.credential.access") {
    return "Gateway accessed provider credential"
  }

  const path = auditPath(entry)
  const pathLabel = path ? labelFromPath(path) : undefined
  if (pathLabel) {
    const verb = CRUD_VERBS[entry.action] ?? capitalize(entry.action)
    return `${verb} ${pathLabel}`
  }

  const crudVerb = CRUD_VERBS[entry.action]
  if (crudVerb) {
    return `${crudVerb} ${resourceLabel(entry.resource)}`
  }

  return `${capitalize(entry.action.replace(/[._]/g, " "))} ${resourceLabel(entry.resource)}`
}

export function formatAuditActor(entry: AuditActivityEntry): string {
  if (entry.actor) return entry.actor.label
  if (entry.actorEmail) return entry.actorEmail
  if (entry.actorId.startsWith("00000000-0000-0000-0000-000000000000")) return "Unknown user"
  return `User ${entry.actorId.slice(0, 8)}…`
}

function harnessDetail(entry: AuditActivityEntry): string[] {
  if (!isHarnessAuditAction(entry.action)) return []
  const event = entry.details?.eventDetails
  if (typeof event !== "object" || event === null) return []
  const { toolName, class: outcome } = event as Record<string, unknown>
  return [toolName, outcome].filter((value): value is string => typeof value === "string" && value.length > 0)
}

export function formatAuditDetail(entry: AuditActivityEntry): string | undefined {
  const parts: string[] = [...harnessDetail(entry)]

  if (
    (entry.action === "auth_failure" || entry.action === "local.app_sign_in") &&
    typeof entry.details?.reason === "string"
  ) {
    parts.push(entry.details.reason)
  }

  if (entry.action.startsWith("gateway.chat.")) {
    const llmToolCallCount = entry.details?.llmToolCallCount
    if (typeof llmToolCallCount === "number" && llmToolCallCount > 0) {
      parts.push(`${llmToolCallCount} LLM tool call${llmToolCallCount === 1 ? "" : "s"}`)
    }
    const sessionId = entry.details?.sessionId
    if (typeof sessionId === "string" && sessionId.length > 0) {
      parts.push(`session ${sessionId.slice(0, 8)}…`)
    }
  }

  if (entry.action.startsWith("gateway.session_crypto.")) {
    const affected = entry.details?.sessionsAffected
    if (typeof affected === "number") {
      parts.push(`${affected} affected session${affected === 1 ? "" : "s"}`)
    }
    const purged = entry.details?.sessionsPurged
    if (typeof purged === "number" && purged > 0) {
      parts.push(`${purged} purged`)
    }
    const reason = entry.details?.reason
    if (typeof reason === "string" && reason.length > 0) {
      parts.push(reason)
    }
    const initiatedBy = entry.details?.initiatedBy
    if (typeof initiatedBy === "string") {
      parts.push(`via ${initiatedBy.replace(/_/g, " ")}`)
    }
  }

  if (entry.action === "gateway.audit.dropped") {
    const dropped = entry.details?.dropped
    if (typeof dropped === "number") {
      parts.push(`${dropped} event${dropped === 1 ? "" : "s"} dropped`)
    }
  }

  if (entry.action === "agent.audit.os_log_report") {
    const records = entry.details?.records
    if (typeof records === "number") {
      parts.push(`${records} record${records === 1 ? "" : "s"} in the OS log`)
    }
  }

  if (entry.action === "agent.audit.report_gap") {
    const expected = entry.details?.expectedSequence
    const first = entry.details?.firstSequence
    if (typeof expected === "number" && typeof first === "number") {
      parts.push(`expected sequence ${expected}, reported from ${first}`)
    }
  }

  if (entry.action === "gateway.usage_provisional.dead_lettered") {
    const attempts = entry.details?.attempts
    if (typeof attempts === "number") {
      parts.push(`${attempts} settlement attempts`)
    }
  }

  const path = auditPath(entry)
  if (path && !labelFromPath(path)) {
    parts.push(path.replace(/^\/api\/v1\//, ""))
  } else if (entry.resourceId && entry.resource !== "auth") {
    parts.push(`${entry.resource}/${entry.resourceId.slice(0, 8)}…`)
  }

  if (entry.ipAddress && entry.ipAddress !== "unknown") {
    parts.push(entry.ipAddress)
  }

  return parts.length > 0 ? parts.join(" · ") : undefined
}

export function auditVisualKind(entry: AuditActivityEntry): AuditVisualKind {
  if (entry.resource === "auth" || AUTH_TITLES[entry.action]) return "auth"
  if (entry.action === "create") return "create"
  if (entry.action === "update") return "update"
  if (entry.action === "delete") return "delete"
  if (entry.action === "get" || entry.action === "decrypt") return "read"
  if (entry.action.startsWith("gateway.chat.") || entry.resource === "llm_chat") return "chat"
  if (entry.action.startsWith("gateway.session_crypto.") || entry.resource === "gateway_session_crypto") {
    return "security"
  }
  if (entry.resource === "gateway_usage_provisional") return "security"
  if (entry.action === "gateway.audit.dropped") return "security"
  if (DEVICE_AUDIT_SECURITY_ACTIONS.has(entry.action)) return "security"
  if (
    entry.action.includes("credential") ||
    entry.action.includes("secret") ||
    entry.resource === "provider_credentials"
  ) {
    return "security"
  }
  return "default"
}

export function auditBadgeClasses(kind: AuditVisualKind): string {
  const styles: Record<AuditVisualKind, string> = {
    auth: "badge-cyan",
    create: "badge-green",
    update: "badge-blue",
    delete: "badge-red",
    read: "badge-gray",
    security: "badge-amber",
    chat: "badge-cyan",
    default: "badge-gray",
  }
  return styles[kind]
}

function capitalize(value: string): string {
  if (!value) return value
  return value.charAt(0).toUpperCase() + value.slice(1)
}
