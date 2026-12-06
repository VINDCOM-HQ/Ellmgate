import { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"
import type { Badge } from "./enrollment-view"

type Gateway = EnrollmentUserKeyAdmin.Readiness["gateway"]
type Counts = EnrollmentUserKeyAdmin.Readiness["counts"]
type Mode = EnrollmentUserKeyAdmin.EnrolledDeviceMode
type Poller = NonNullable<Gateway["pollers"]>[number]

const MODE_RANK: Readonly<Record<Mode, number>> = { off: 0, report: 1, enforce: 2 }

export const MODE_OPTIONS: ReadonlyArray<{ readonly mode: Mode; readonly label: string; readonly hint: string }> = [
  { mode: "off", label: "Off", hint: "Every device is admitted." },
  {
    mode: "report",
    label: "Report only",
    hint: "Every device is admitted; the console audits and the gateway counts who would be refused.",
  },
  {
    mode: "enforce",
    label: "Enforce",
    hint: "Only machine-attested devices with a recent attestation and single-device enrolments are admitted.",
  },
]

const MODE_BADGES: Readonly<Record<Mode, Badge>> = {
  off: { label: "Off", className: "badge badge-gray" },
  report: { label: "Report only", className: "badge badge-amber" },
  enforce: { label: "Enforced", className: "badge badge-green" },
}

const WOULD_REFUSE_LABELS: Readonly<Record<keyof EnrollmentUserKeyAdmin.WouldRefuse["reasons"], string>> = {
  noProof: "No device proof",
  asserted: "Asserted, not attested",
  attestationStale: "Attestation stale",
  noMak: "No machine attestation key",
  machineProof: "Machine proof only",
}

export const BROWSER_SCOPE_NOTE =
  "Browser sign-ins are not device-bound: they keep chat and sessions but not engine tools. On Enterprise, enforce device posture for the WebUI in your identity provider."

export function gatewayBadge(gateway: Gateway): Badge {
  switch (gateway.state) {
    case "confirmed":
      return { label: "Gateway ready", className: "badge badge-green" }
    case "stale":
      return { label: "Gateway not seen in the last five minutes", className: "badge badge-amber" }
    case "never":
      return { label: "No gateway has checked in", className: "badge badge-gray" }
    case "unknown":
      return { label: "Gateway status unavailable", className: "badge badge-gray" }
  }
}

export function readinessSummary(readiness: { readonly counts: Counts; readonly refusedUsers: number }): {
  total: number
  admitted: number
  lockedOut: number
} {
  const counts = readiness.counts
  const total = counts.attestedFresh + counts.userEnrollment + counts.attestedStale + counts.asserted + counts.proofLess
  const lockedOut = Math.min(Math.max(readiness.refusedUsers, 0), total)
  return { total, admitted: total - lockedOut, lockedOut }
}

function gatewaysReady(gateway: Gateway, capable: (poller: Poller) => boolean): boolean {
  return (
    gateway.state === "confirmed" &&
    gateway.pollers !== null &&
    gateway.pollers.length > 0 &&
    gateway.pollers.every(capable)
  )
}

export function canSelectMode(current: Mode, target: Mode, gateway: Gateway): boolean {
  if (current === target) return false
  if (target === "enforce") return gatewaysReady(gateway, (poller) => poller.deviceEnforcement)
  if (target === "report") return gatewaysReady(gateway, (poller) => poller.reportMode)
  return true
}

export function needsOwnerStepUp(current: Mode, target: Mode): boolean {
  return MODE_RANK[target] < MODE_RANK[current]
}

export function modeBadge(mode: Mode): Badge {
  return MODE_BADGES[mode]
}

export function wouldRefuseSummary(wouldRefuse: EnrollmentUserKeyAdmin.WouldRefuse): {
  headline: string
  reasons: Array<{ label: string; users: number }>
} {
  const window = `in the last ${wouldRefuse.windowDays} days`
  const headline =
    wouldRefuse.users === 0
      ? `No user would have been refused at the console ${window}.`
      : `${wouldRefuse.users} ${wouldRefuse.users === 1 ? "user" : "users"} would have been refused at the console ${window}.`
  const reasons = EnrollmentUserKeyAdmin.WOULD_REFUSE_REASONS.map(
    (reason) => EnrollmentUserKeyAdmin.WOULD_REFUSE_REASON_KEYS[reason],
  )
    .filter((key) => wouldRefuse.reasons[key] > 0)
    .map((key) => ({ label: WOULD_REFUSE_LABELS[key], users: wouldRefuse.reasons[key] }))
  return { headline, reasons }
}

const MESSAGES: Record<string, string> = {
  gateway_enforcement_unconfirmed:
    "Every gateway must support device enforcement and one must have polled in the last five minutes. Update the gateways and try again.",
  gateway_report_unconfirmed:
    "Every gateway must support report mode and one must have polled in the last five minutes. Update the gateways and try again.",
  owner_required: "Only the owner can relax this requirement.",
  password_required: "Enter the owner password to relax this requirement.",
  reauthentication_failed: "The password was not accepted.",
  recent_sign_in_required: "Sign out and back in, then try again within five minutes.",
  session_required: "Sign in to the console again to change this setting.",
  rate_limited: "Too many attempts. Wait a few minutes and try again.",
}

export function settingsErrorMessage(code: string | undefined): string {
  return code !== undefined && Object.hasOwn(MESSAGES, code)
    ? (MESSAGES[code] ?? "")
    : "The setting could not be changed. Try again."
}

export function webuiWarning(status: EnrollmentUserKeyAdmin.Settings["enterpriseWebui"]): string | null {
  return status === "missing"
    ? "Enterprise SSO has no dedicated WebUI client ID, so the WebUI will be refused while this is on. Add one on the Identity Provider page."
    : null
}

export const ATTESTATION_WINDOW_MIN_HOURS = EnrollmentUserKeyAdmin.MIN_ATTESTATION_HOURS
export const ATTESTATION_WINDOW_MAX_HOURS = EnrollmentUserKeyAdmin.MAX_ATTESTATION_HOURS

const WHOLE_HOURS_PATTERN = /^\d{1,3}$/

export type AttestationWindowChange =
  | { readonly kind: "invalid"; readonly message: string }
  | { readonly kind: "unchanged" }
  | { readonly kind: "narrow" | "widen"; readonly hours: number }

export function attestationWindowChange(current: number, raw: string): AttestationWindowChange {
  const trimmed = raw.trim()
  const hours = WHOLE_HOURS_PATTERN.test(trimmed) ? Number(trimmed) : Number.NaN
  if (!Number.isInteger(hours) || hours < ATTESTATION_WINDOW_MIN_HOURS || hours > ATTESTATION_WINDOW_MAX_HOURS) {
    return {
      kind: "invalid",
      message: `Enter a whole number of hours from ${ATTESTATION_WINDOW_MIN_HOURS} to ${ATTESTATION_WINDOW_MAX_HOURS}.`,
    }
  }
  if (hours === current) return { kind: "unchanged" }
  return { kind: hours > current ? "widen" : "narrow", hours }
}
