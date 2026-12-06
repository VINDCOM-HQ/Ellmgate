import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import type { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"

export type Badge = { readonly label: string; readonly className: string }

export function tokenStatus(token: EnrollmentToken.Info, now: Date = new Date()): EnrollmentToken.Status {
  if (token.revoked) return "revoked"
  if (!token.expiresAt || new Date(token.expiresAt).getTime() <= now.getTime()) return "expired"
  if (token.activationCount >= token.maxActivations) return "exhausted"
  return "active"
}

export type TokenAction = "revoke" | "delete" | "none"

export function tokenAction(token: EnrollmentToken.Info, now: Date = new Date()): TokenAction {
  if (tokenStatus(token, now) === "active") return "revoke"
  return token.deviceCount === 0 ? "delete" : "none"
}

export type TokenListView = { readonly tokens: readonly EnrollmentToken.Info[]; readonly hiddenCount: number }

export function visibleTokens(
  tokens: readonly EnrollmentToken.Info[],
  showInactive: boolean,
  now: Date = new Date(),
): TokenListView {
  if (showInactive) return { tokens, hiddenCount: 0 }
  const active = tokens.filter((token) => tokenStatus(token, now) === "active")
  return { tokens: active, hiddenCount: tokens.length - active.length }
}

const DELETE_REFUSAL_TEXT: Readonly<Record<EnrollmentToken.DeleteRefusal, string>> = {
  enrollment_token_active: "Revoke this token before deleting it.",
  enrollment_token_has_devices: "This token enrolled devices, so it is kept as their record.",
}

export function deleteRefusalText(code: string | undefined): string | null {
  const parsed = EnrollmentToken.DeleteRefusal.safeParse(code)
  return parsed.success ? DELETE_REFUSAL_TEXT[parsed.data] : null
}

export function tokenBadge(token: EnrollmentToken.Info, now: Date = new Date()): Badge {
  switch (tokenStatus(token, now)) {
    case "active":
      return token.usageAlertedAt
        ? { label: `${EnrollmentProtocol.USAGE_ALERT_PERCENT}% used`, className: "badge badge-amber" }
        : { label: "Active", className: "badge badge-green" }
    case "expired":
      return { label: "Expired", className: "badge badge-gray" }
    case "exhausted":
      return { label: "Used up", className: "badge badge-gray" }
    case "revoked":
      return { label: "Revoked", className: "badge badge-red" }
  }
}

export function tokenClassLabel(tokenClass: EnrollmentToken.TokenClass): string {
  switch (tokenClass) {
    case "link":
      return "Single device"
    case "bulk":
      return "Bulk (MDM)"
    case "bot_replica":
      return "Bot host replica"
  }
}

export function activationBadge(activation: EnrollmentToken.Activation): Badge {
  switch (activation.status) {
    case "active":
      return { label: "Enrolled", className: "badge badge-green" }
    case "revoked":
      return { label: "Revoked", className: "badge badge-red" }
    case "unenrolled":
      return { label: "Unenrolled", className: "badge badge-gray" }
  }
}

export function shortThumbprint(thumbprint: string): string {
  return `${thumbprint.slice(0, 8)}…${thumbprint.slice(-4)}`
}

export function cloneBadge(activation: EnrollmentToken.Activation): (Badge & { readonly title: string }) | null {
  if (!activation.possibleClone) return null
  return {
    label: "Possible clone",
    className: "badge badge-amber",
    title:
      "Agents on two or more hostnames used this enrolment in the last 24 hours. Check whether the machine was imaged after enrolment; nothing was revoked.",
  }
}

export function canRevoke(activation: EnrollmentToken.Activation): boolean {
  return activation.status === "active"
}

export function usageLabel(token: EnrollmentToken.Info): string {
  const cap = token.hourlyCap ? `, ${token.hourlyCap}/hour` : ""
  return `${token.activationCount} / ${token.maxActivations}${cap}`
}

export function platformLabel(platform: string | null): string {
  switch (platform) {
    case "windows":
      return "Windows"
    case "macos":
      return "macOS"
    case "linux":
      return "Linux"
    default:
      return "Not reported"
  }
}

export function formatTimestamp(value: string | null, empty = "Never"): string {
  if (!value) return empty
  return new Date(value).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
}

export function attestationLabel(activation: EnrollmentToken.Activation): string {
  switch (activation.makProtection) {
    case "tpm":
      return "TPM (reported)"
    case "software":
      return "Software (reported)"
    case null:
      return "None"
  }
}

export function userKeyUsage(activation: EnrollmentToken.Activation): {
  readonly label: string
  readonly atCap: boolean
} {
  return {
    label: `${activation.userKeyCount} of ${activation.userKeyCap}`,
    atCap: activation.userKeyCount >= activation.userKeyCap,
  }
}

export type Chip = Badge & { readonly title: string }

export function userKeyTierChip(key: EnrollmentUserKeyAdmin.UserKeyView): Chip {
  return key.binding === "machine_attested"
    ? {
        label: "Machine-attested",
        className: "badge badge-green",
        title: "Registered with a co-signature from the machine attestation key",
      }
    : { label: "Asserted", className: "badge badge-gray", title: "Asserted keys are not proof of an enrolled device" }
}

const HOUR_MS = 3_600_000

export function userKeyAttestation(
  key: EnrollmentUserKeyAdmin.UserKeyView,
  maxAgeHours: number,
  now: Date = new Date(),
): { readonly label: string; readonly stale: boolean } {
  if (key.binding !== "machine_attested" || !key.attestedAt) return { label: "Not attested", stale: false }
  const hours = Math.floor((now.getTime() - new Date(key.attestedAt).getTime()) / HOUR_MS)
  const stale = hours >= maxAgeHours
  return { label: `${hours} h ago${stale ? " (stale)" : ""}`, stale }
}

export function canRevokeUserKey(key: EnrollmentUserKeyAdmin.UserKeyView): boolean {
  return key.status === "active"
}

const REASON_LABELS: Readonly<Record<EnrollmentUserKeyAdmin.StatusReason, string>> = {
  admin: "by an administrator",
  machine_revoked: "machine revoked",
  machine_unenrolled: "machine unenrolled",
  user_suspended: "user suspended",
  user_deleted: "user deleted",
  idp_refused: "sign-in refused",
  subject_mismatch: "used by another account",
  relinquished: "released by the device",
  dormant: "unused",
  superseded: "replaced",
  cap_evicted: "machine at its user limit",
  mak_replaced: "attestation key replaced",
}

export function userKeyStatusBadge(key: EnrollmentUserKeyAdmin.UserKeyView): Badge {
  const reason = key.statusReason ? ` (${REASON_LABELS[key.statusReason]})` : ""
  switch (key.status) {
    case "active":
      return { label: "Active", className: "badge badge-green" }
    case "revoked":
      return { label: `Revoked${reason}`, className: "badge badge-red" }
    case "superseded":
      return { label: "Replaced", className: "badge badge-gray" }
    case "expired":
      return { label: `Expired${reason}`, className: "badge badge-gray" }
    case "relinquished":
      return { label: `Released${reason}`, className: "badge badge-gray" }
  }
}
