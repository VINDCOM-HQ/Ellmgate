import type { ClientFailure, ClientResult } from "./client"
import type { EngineExport } from "./engine-export"

type SessionExportPolicy = EngineExport.Policy
type ExportPurpose = EngineExport.Purpose
type ExportAudience = EngineExport.Audience

export const EXPORTS_CONTEXT_KEY = "ellmgate.sessionExportsEnabled"
export const DISABLED_MESSAGE = "Session exports are disabled by your administrator"
export const UNAVAILABLE_MESSAGE =
  "Session exports need a signed-in Admin Console connection. Sign in to Ellmgate and try again."

export interface ExportGate {
  enabled: boolean
  available: boolean
  policy?: SessionExportPolicy
}

export const CLOSED_GATE: ExportGate = { enabled: false, available: false }

export function gateFromPolicy(result: ClientResult<EngineExport.PolicyStatus>): ExportGate {
  if (!result.ok) return CLOSED_GATE
  const { policy, available } = result.data
  if (policy.enabled !== true) return { ...CLOSED_GATE, available }
  return { enabled: true, available, policy }
}

export type GateRefusal = { refused: true; message: string } | { refused: false; policy: SessionExportPolicy }

export function checkShareGate(gate: ExportGate): GateRefusal {
  if (!gate.enabled || !gate.policy) return { refused: true, message: DISABLED_MESSAGE }
  if (!gate.available) return { refused: true, message: UNAVAILABLE_MESSAGE }
  return { refused: false, policy: gate.policy }
}

const ERROR_MESSAGES: Readonly<Record<string, string>> = {
  session_exports_disabled: DISABLED_MESSAGE,
  session_not_found: "That session no longer exists.",
  not_found: "That shared session was not found, has expired, or you do not have access to it.",
  preview_expired: "The preview expired. Run Share Session again.",
  bundle_too_large: "This session is larger than your administrator allows for sharing.",
  console_unavailable: "The Admin Console is not reachable. Try again shortly.",
  not_signed_in: UNAVAILABLE_MESSAGE,
  rate_limited: "Too many session export requests. Wait a moment and try again.",
  invalid_request: "The request was not valid.",
  legal_hold: "This shared session is on legal hold and cannot be changed.",
  engine_unreachable: "The Ellmgate engine is not running.",
}

export function errorMessage(failure: ClientFailure): string {
  const known = new Map(Object.entries(ERROR_MESSAGES)).get(failure.code)
  if (known) return known
  if (failure.status === 422) return "Your administrator's secret policy blocked this share."
  return failure.message
}

export function resolveSessionId(argument: unknown, activeSessionId: string | undefined): string | undefined {
  if (typeof argument === "string" && argument.trim().length > 0) return argument.trim()
  return activeSessionId
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function redactionSummary(counts: Readonly<Record<string, number>>, total: number): string {
  if (total === 0) return "No secrets were found."
  const parts = Object.entries(counts)
    .filter(([, count]) => count > 0)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([kind, count]) => `${kind}: ${count}`)
  const noun = total === 1 ? "item was" : "items were"
  return `${total} ${noun} redacted${parts.length > 0 ? ` (${parts.join(", ")})` : ""}.`
}

export function previewDetail(preview: EngineExport.Preview): string {
  const { stats } = preview
  const lines = [
    `${stats.messages} messages, ${stats.toolCalls} tool calls, ${stats.diffs} diffs, ${formatBytes(preview.bytes)}.`,
    redactionSummary(preview.redaction.counts, preview.redaction.total),
    preview.includesReasoning ? "Reasoning is included." : "Reasoning is not included.",
    preview.toolOutput === "none"
      ? "Tool output is not included."
      : `Tool output is truncated${preview.truncatedToolOutputs > 0 ? ` (${preview.truncatedToolOutputs} outputs shortened)` : ""}.`,
  ]
  return preview.omittedAttachments > 0
    ? [...lines, `${preview.omittedAttachments} attachments are left out.`].join("\n")
    : lines.join("\n")
}

export interface PurposeItem {
  label: string
  description: string
  purpose: ExportPurpose
}

function purposeItem(purpose: ExportPurpose): PurposeItem {
  switch (purpose) {
    case "colleague":
      return { label: "Colleague", description: "Share with named people, roles or departments", purpose }
    case "support":
      return { label: "Support", description: "Share with your support team only", purpose }
    case "archive":
      return { label: "Archive", description: "Keep a sealed record for long-term retention", purpose }
  }
}

export function purposeItems(policy: SessionExportPolicy): PurposeItem[] {
  return policy.allowedPurposes.map(purposeItem)
}

export function needsAudience(purpose: ExportPurpose): boolean {
  return purpose !== "support"
}

export type AudienceKind = "user" | "role" | "department"

export interface AudienceItem {
  key: string
  kind: AudienceKind
  id: string
  label: string
  description: string
}

export function audienceItems(candidates: EngineExport.AudienceCandidates): AudienceItem[] {
  const users = candidates.audience.users
    ? candidates.users.map((user) => ({
        key: `user:${user.id}`,
        kind: "user" as const,
        id: user.id,
        label: user.displayName || user.email || user.id,
        description: user.email && user.displayName ? `User, ${user.email}` : "User",
      }))
    : []
  const roles = candidates.audience.roles
    ? candidates.roles.map((role) => ({
        key: `role:${role.id}`,
        kind: "role" as const,
        id: role.id,
        label: role.name,
        description: "Role",
      }))
    : []
  const departments = candidates.audience.departments
    ? candidates.departments.map((department) => ({
        key: `department:${department.id}`,
        kind: "department" as const,
        id: department.id,
        label: department.name,
        description: department.code ? `Department, ${department.code}` : "Department",
      }))
    : []
  return [...users, ...roles, ...departments]
}

export function mergeAudience(selected: readonly AudienceItem[], results: readonly AudienceItem[]): AudienceItem[] {
  const selectedKeys = new Set(selected.map((item) => item.key))
  return [...selected, ...results.filter((item) => !selectedKeys.has(item.key))]
}

export function buildAudience(selected: readonly AudienceItem[], includeSubDepartments: boolean): ExportAudience {
  const idsOf = (kind: AudienceKind) => [
    ...new Set(selected.filter((item) => item.kind === kind).map((item) => item.id)),
  ]
  return {
    users: idsOf("user"),
    roles: idsOf("role"),
    departments: idsOf("department").map((id) => ({ id, includeSubDepartments })),
    access: "view",
  }
}

export async function chooseAudienceScope(
  selected: readonly AudienceItem[],
  subDepartmentsAllowed: boolean,
  choose: () => Promise<boolean | undefined>,
): Promise<ExportAudience | undefined> {
  if (!subDepartmentsAllowed || !selected.some((item) => item.kind === "department"))
    return buildAudience(selected, false)
  const include = await choose()
  return include === undefined ? undefined : buildAudience(selected, include)
}

export function emptyAudience(): ExportAudience {
  return { users: [], roles: [], departments: [], access: "view" }
}

export function validateTtl(text: string, policy: SessionExportPolicy): string | undefined {
  const trimmed = text.trim()
  if (!/^\d+$/.test(trimmed)) return "Enter a whole number of days."
  const days = Number(trimmed)
  if (days < 1) return "Expiry must be at least 1 day."
  if (days > policy.maxTtlDays) return `Expiry cannot be more than ${policy.maxTtlDays} days.`
  return undefined
}

export function parseTtl(text: string, policy: SessionExportPolicy): number | undefined {
  return validateTtl(text, policy) === undefined ? Number(text.trim()) : undefined
}

export interface ShareChoices {
  title: string
  purpose: ExportPurpose
  audience: ExportAudience
  ttlDays: number
}

export function audienceDescription(audience: ExportAudience, purpose: ExportPurpose): string {
  if (!needsAudience(purpose)) return "your support team"
  const parts = [
    audience.users.length > 0 ? `${audience.users.length} ${audience.users.length === 1 ? "user" : "users"}` : "",
    audience.roles.length > 0 ? `${audience.roles.length} ${audience.roles.length === 1 ? "role" : "roles"}` : "",
    audience.departments.length > 0
      ? `${audience.departments.length} ${audience.departments.length === 1 ? "department" : "departments"}${audience.departments.some((entry) => entry.includeSubDepartments) ? " (including sub-departments)" : ""}`
      : "",
  ].filter((part) => part.length > 0)
  return parts.length > 0 ? parts.join(", ") : "only you and administrators"
}

export function confirmDetail(choices: ShareChoices): string {
  const lines = [
    `Purpose: ${purposeItem(choices.purpose).label}`,
    `Shared with: ${audienceDescription(choices.audience, choices.purpose)}`,
    needsAudience(choices.purpose) ? "Access: view only" : "",
    `Expires in: ${choices.ttlDays} ${choices.ttlDays === 1 ? "day" : "days"}`,
    "The snapshot is sealed and cannot be edited after sharing.",
  ]
  return lines.filter((line) => line.length > 0).join("\n")
}

export function exportDoneMessage(result: EngineExport.Receipt): string {
  const expiry = formatDate(result.expiresAt)
  const base = `Session shared. Export id ${result.id}, expires ${expiry}.`
  return result.injectionSuspected
    ? `${base} The content was flagged as a possible prompt injection, so recipients will see a warning.`
    : base
}

export function formatDate(iso: string): string {
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return iso
  return parsed.toISOString().slice(0, 10)
}
