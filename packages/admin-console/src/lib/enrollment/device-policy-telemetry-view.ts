import type { DevicePolicyTelemetry } from "@vindcom/platform-core/schemas/device-policy-telemetry"
import type { GatewayDeviceRefusals } from "@vindcom/platform-core/schemas/gateway-device-refusals"
import type { Badge } from "./enrollment-view"

type Category = GatewayDeviceRefusals.Category

const CATEGORY_LABELS: Readonly<Record<Category, string>> = {
  no_assertion: "No assertion (unenrolled device or an engine without device keys)",
  bad_signature: "Bad signature or certificate",
  revoked: "Revoked device or key",
  stale: "Stale, replayed or rewritten request (timestamp, nonce or URL)",
  not_attested: "Not attested (asserted binding or stale attestation)",
}

const WINDOW_LABELS: Readonly<Record<DevicePolicyTelemetry.Window, string>> = {
  "24h": "24 hours",
  "7d": "7 days",
  "30d": "30 days",
}

const DEVICE_STATUS: Readonly<Record<DevicePolicyTelemetry.DeviceStatus, Badge>> = {
  active: { label: "Active", className: "badge badge-green" },
  unenrolled: { label: "Unenrolled", className: "badge badge-amber" },
  revoked: { label: "Revoked", className: "badge badge-red" },
  unknown: { label: "Not found", className: "badge badge-gray" },
}

const ISSUER_LABELS: Readonly<Record<GatewayDeviceRefusals.ClientIssuer, string>> = {
  local: "console sign-in",
  enterprise: "enterprise SSO",
}

export function categoryLabel(category: Category): string {
  return CATEGORY_LABELS[category]
}

export function windowLabel(window: DevicePolicyTelemetry.Window): string {
  return WINDOW_LABELS[window]
}

export function deviceStatusBadge(status: DevicePolicyTelemetry.DeviceStatus): Badge {
  return DEVICE_STATUS[status]
}

export function clientLabel(client: {
  readonly issuer: GatewayDeviceRefusals.ClientIssuer
  readonly clientId: string
}): string {
  return `${client.clientId} (${ISSUER_LABELS[client.issuer]})`
}

export type CategoryCell = {
  readonly window: DevicePolicyTelemetry.Window
  readonly requests: number
  readonly users: number
}
export type CategoryRow = {
  readonly category: Category
  readonly label: string
  readonly cells: readonly CategoryCell[]
}

export function categoryRows(windows: readonly DevicePolicyTelemetry.WindowSummary[]): CategoryRow[] {
  const categories = windows[0]?.categories.map((entry) => entry.category) ?? []
  return categories.map((category) => ({
    category,
    label: categoryLabel(category),
    cells: windows.map((summary) => {
      const entry = summary.categories.find((candidate) => candidate.category === category)
      return { window: summary.window, requests: entry?.requests ?? 0, users: entry?.users ?? 0 }
    }),
  }))
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`

function refusingDetail(safe: DevicePolicyTelemetry.SafeToEnforce): string {
  const parts = [
    safe.gatewayWouldRefuseUsers > 0 ? `${plural(safe.gatewayWouldRefuseUsers, "user")} at the gateway` : null,
    safe.consoleWouldRefuseUsers > 0 ? `${plural(safe.consoleWouldRefuseUsers, "user")} at the console` : null,
  ].filter((part): part is string => part !== null)
  return `In the last ${safe.minimumDays} days Enforce would have refused ${parts.join(" and ")}. Fix or accept them before enforcing.`
}

function collectingDetail(safe: DevicePolicyTelemetry.SafeToEnforce): string {
  if (safe.observedDays === null) {
    return `The start of report mode is not in the audit trail. Keep Report only on for ${safe.minimumDays} more days.`
  }
  return `Report mode has run for ${safe.observedDays} of ${safe.minimumDays} days and nobody would have been refused yet.`
}

const records = (count: number, requests: number): string =>
  `${plural(count, "record")} (${plural(requests, "request")})`

const OUTDATED_NEXT_STEP =
  "Upgrade every gateway replica, check that each one reaches the console with its service token, then wait 7 days so every heartbeat in the window comes from a current one."

function outdatedProblem(evidence: DevicePolicyTelemetry.Evidence): string {
  const parts = [
    evidence.outdatedGateways > 0
      ? `${plural(evidence.outdatedGateways, "gateway")} reported with a version that predates complete would-refuse reporting.`
      : null,
    evidence.silentGateways > 0
      ? `${plural(evidence.silentGateways, "gateway")} polled the console in the last 10 minutes without a heartbeat.`
      : null,
    evidence.gatewayInventoryAvailable
      ? null
      : "The console could not read which gateways polled it recently, so it cannot tell whether every gateway reports.",
  ].filter((part): part is string => part !== null)
  return parts.join(" ")
}

export type InsufficientStep = {
  readonly reason: DevicePolicyTelemetry.InsufficientReason
  readonly problem: string
  readonly nextStep: string
}

function insufficientStep(
  reason: DevicePolicyTelemetry.InsufficientReason,
  evidence: DevicePolicyTelemetry.Evidence,
): InsufficientStep {
  switch (reason) {
    case "no_heartbeat":
      return {
        reason,
        problem: "No gateway sent a would-refuse heartbeat in the last 7 days.",
        nextStep:
          "Upgrade every gateway to a release that sends heartbeats and check that it reaches the console with its service token.",
      }
    case "no_evaluated_requests":
      return {
        reason,
        problem: "The gateways evaluated no request under the Report only policy in the last 7 days.",
        nextStep: "Keep Report only on while people use the clients, then check again once traffic has gone through.",
      }
    case "dropped_records":
      return {
        reason,
        problem: `The gateways dropped ${records(evidence.droppedRecords, evidence.droppedRequests)} they could not deliver.`,
        nextStep:
          "Check the gateway logs and gateway_device_refusal_audit_dropped_total, raise the window cap if it was reached, then wait for 7 days without drops.",
      }
    case "outdated_gateway":
      return { reason, problem: outdatedProblem(evidence), nextStep: OUTDATED_NEXT_STEP }
  }
}

export function insufficientSteps(safe: DevicePolicyTelemetry.SafeToEnforce): InsufficientStep[] {
  return safe.insufficient.map((reason) => insufficientStep(reason, safe.evidence))
}

export function evidenceSummary(evidence: DevicePolicyTelemetry.Evidence): string {
  if (evidence.heartbeats === 0) return "No gateway heartbeat reached the console in the last 7 days."
  const dropped =
    evidence.droppedRecords > 0 || evidence.droppedRequests > 0
      ? `${records(evidence.droppedRecords, evidence.droppedRequests)} dropped.`
      : "Nothing was dropped."
  return `${plural(evidence.gatewayInstances, "gateway")} sent ${plural(evidence.heartbeats, "heartbeat")} in the last 7 days, covering ${plural(evidence.evaluatedRequests, "request")} in report mode. ${dropped}`
}

export function safeVerdict(safe: DevicePolicyTelemetry.SafeToEnforce): {
  readonly badge: Badge
  readonly detail: string
} {
  switch (safe.state) {
    case "safe":
      return {
        badge: { label: "Safe to enforce", className: "badge badge-green" },
        detail: `Report mode has run for ${safe.observedDays ?? safe.minimumDays} days and no user would have been refused in the last ${safe.minimumDays} days.`,
      }
    case "not_safe":
      return { badge: { label: "Not safe yet", className: "badge badge-red" }, detail: refusingDetail(safe) }
    case "collecting":
      return { badge: { label: "Collecting data", className: "badge badge-amber" }, detail: collectingDetail(safe) }
    case "insufficient_data":
      return {
        badge: { label: "Insufficient data", className: "badge badge-amber" },
        detail:
          "Nobody would have been refused, but the gateways cannot show they reported every request. Fix the points below before enforcing.",
      }
    case "not_reporting":
      return {
        badge: { label: "Not in report mode", className: "badge badge-gray" },
        detail: "Select Report only on Settings, Enrolled Devices to measure who Enforce would refuse.",
      }
    case "enforcing":
      return {
        badge: { label: "Enforcing", className: "badge badge-green" },
        detail: "Require enrolled device is enforced. The counts below are refusals.",
      }
  }
}
