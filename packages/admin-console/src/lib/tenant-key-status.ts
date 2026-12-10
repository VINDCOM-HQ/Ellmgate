import { z } from "zod"
import { canManage } from "./access-permissions"

export const TenantKeyRotation = z.object({
  id: z.string(),
  status: z.enum(["running", "completed", "cancelled"]),
  phase: z.enum(["resealing", "retiring", "blocked", "completed", "cancelled"]),
  fromVersion: z.number().int(),
  toVersion: z.number().int(),
  resealed: z.number().int().min(0),
  remaining: z.number().int().min(0),
  unreadable: z.number().int().min(0),
  blockedReason: z
    .enum([
      "tenant_secret_unreadable",
      "unregistered_sealed_column",
      "enterprise_families_unavailable",
      "family_descriptor_invalid",
      "family_descriptor_missing",
    ])
    .nullable(),
  families: z.array(
    z.object({
      family: z.string(),
      resealed: z.number().int().min(0),
      remaining: z.number().int().min(0),
      unreadable: z.number().int().min(0),
    }),
  ),
  startedAt: z.string(),
  updatedAt: z.string(),
  completedAt: z.string().nullable(),
  cancelledAt: z.string().nullable(),
})

export type TenantKeyRotation = z.infer<typeof TenantKeyRotation>

export const TenantKeyStatus = z.object({
  keyProvider: z.string(),
  initialised: z.boolean(),
  provider: z.string().nullable(),
  createdAt: z.string().nullable(),
  rotatedAt: z.string().nullable(),
  cryptoPeriodDays: z.number(),
  ageDays: z.number().nullable(),
  overdue: z.boolean(),
  dueInDays: z.number().nullable(),
  activeVersion: z.number().int().nullable(),
  rotation: TenantKeyRotation.nullable(),
})

export type TenantKeyStatus = z.infer<typeof TenantKeyStatus>

export type TenantKeyRotationNotice = { readonly kind: "overdue" | "due"; readonly text: string }

function dayCount(days: number): string {
  return `${days} ${days === 1 ? "day" : "days"}`
}

export function tenantKeyAgeLabel(days: number | null): string {
  return days === null ? "Unknown" : dayCount(days)
}

export function tenantKeyRotationNotice(status: TenantKeyStatus): TenantKeyRotationNotice | null {
  if (status.overdue) {
    return {
      kind: "overdue",
      text: `Overdue for rotation. This key is ${tenantKeyAgeLabel(status.ageDays)} old, past its ${status.cryptoPeriodDays}-day crypto period. Rotate it below. Overdue keys are recorded in the Audit Trail.`,
    }
  }
  if (status.dueInDays === null) return null
  return {
    kind: "due",
    text: `Crypto period ${status.cryptoPeriodDays} days. Due for rotation in ${dayCount(status.dueInDays)}.`,
  }
}

export function canRotateTenantKey(flags: Readonly<Record<string, boolean>> | undefined): boolean {
  return canManage(flags ?? {}, "platform")
}

const FAMILY_LABELS: Readonly<Record<string, string>> = {
  "llm_config.provider_config": "Model provider settings",
  "mcp_server.secrets": "MCP server secrets",
  "mcp_server.headers": "MCP server headers",
  "mcp_server.tenant_credential": "MCP server shared credential",
  "declarative_plugin.secrets": "Plugin secrets",
  "mail_settings.password": "Email server password",
  "network_proxy_settings.credentials": "Network proxy credentials",
  "integration_access_key.rotation_receipt_token": "Integration key rotation receipts",
  "mcp_oauth_client.client_secret": "MCP OAuth client secrets",
  "mcp_oauth_client.registration_access_token": "MCP OAuth registration tokens",
  "mcp_tool_call_capture.payload": "Captured MCP tool calls",
  "config_signing_key.private_key": "Config signing key",
  "console_assertion_key.private_key": "Console assistant assertion key",
  "tenant.tenant_api_key": "Tenant API key",
  "tenant.license_key": "Licence key",
  "tenant.activation_registration_token": "Activation registration token",
  "enrollment_token.enrollment_key": "Enrolment tokens",
  "session_export.title": "Session export titles",
  "session_export.content": "Session export content",
  "audit_fingerprint_key.key": "Audit fingerprint keys",
  "canary_token.token": "Canary tokens",
  "canary_setting.webhook_secret": "Canary webhook secret",
}

export function sealedFamilyLabel(family: string): string {
  return FAMILY_LABELS[family] ?? family
}

export function tenantKeyRotationRunning(status: TenantKeyStatus): boolean {
  return status.rotation?.status === "running"
}

export function canStartTenantKeyRotation(
  flags: Readonly<Record<string, boolean>> | undefined,
  status: TenantKeyStatus,
): boolean {
  return canRotateTenantKey(flags) && status.initialised && !tenantKeyRotationRunning(status)
}

export function canCancelTenantKeyRotation(
  flags: Readonly<Record<string, boolean>> | undefined,
  status: TenantKeyStatus,
): boolean {
  return (
    canRotateTenantKey(flags) &&
    status.rotation?.status === "running" &&
    status.rotation.blockedReason === "tenant_secret_unreadable"
  )
}

export function tenantKeyRotationCancelPath(rotation: TenantKeyRotation): string {
  return `/api/v1/security/tenant-key/rotations/${encodeURIComponent(rotation.id)}/cancellation`
}

export type TenantKeyRotationProgress = { readonly done: number; readonly total: number; readonly percent: number }

export function tenantKeyRotationProgress(rotation: TenantKeyRotation): TenantKeyRotationProgress {
  const total = rotation.resealed + rotation.remaining
  const percent = total === 0 ? 100 : Math.floor((rotation.resealed / total) * 100)
  return { done: rotation.resealed, total, percent }
}

function unreadableSummary(rotation: TenantKeyRotation, old: string): string {
  const families = rotation.families
    .filter((family) => family.unreadable > 0)
    .map((family) => sealedFamilyLabel(family.family))
  const subject = rotation.unreadable === 1 ? "1 stored value cannot" : `${rotation.unreadable} stored values cannot`
  const pronoun = rotation.unreadable === 1 ? "it" : "them"
  return `${subject} be opened with any key, so ${old} is kept. Re-enter ${pronoun} to finish: ${families.join(", ")}.`
}

function blockedSummary(rotation: TenantKeyRotation): string {
  const old = `key version ${rotation.fromVersion}`
  switch (rotation.blockedReason) {
    case "tenant_secret_unreadable":
      return unreadableSummary(rotation, old)
    case "unregistered_sealed_column":
      return `Values sealed with ${old} were found in a column the rotation does not cover, so ${old} is kept. Contact support.`
    case "enterprise_families_unavailable":
      return `The Enterprise module that lists its sealed fields could not load, so ${old} is kept. It retries automatically.`
    default:
      return `The list of sealed fields is incomplete, so ${old} is kept. Contact support.`
  }
}

export function tenantKeyRotationSummary(rotation: TenantKeyRotation): string {
  switch (rotation.phase) {
    case "resealing": {
      const progress = tenantKeyRotationProgress(rotation)
      return `Moving stored secrets to key version ${rotation.toVersion}: ${progress.done} of ${progress.total} done.`
    }
    case "retiring":
      return `Every stored secret now uses key version ${rotation.toVersion}. Key version ${rotation.fromVersion} is retired after a short safety wait.`
    case "blocked":
      return blockedSummary(rotation)
    case "completed":
      return `Completed. Key version ${rotation.toVersion} is active and key version ${rotation.fromVersion} is retired.`
    case "cancelled":
      return `Cancelled. Key version ${rotation.fromVersion} stays active. Values already moved to key version ${rotation.toVersion} stay readable, and the next rotation moves them on.`
  }
}
