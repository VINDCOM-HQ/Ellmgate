import { DevicePolicyTelemetry } from "@vindcom/platform-core/schemas/device-policy-telemetry"
import type { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"
import { GatewayDeviceHeartbeat } from "@vindcom/platform-core/schemas/gateway-device-heartbeat"

const DAY_MS = 86_400_000
const MINIMUM_REPORT_MS = DevicePolicyTelemetry.MINIMUM_REPORT_DAYS * DAY_MS

export type HeartbeatEvidence = {
  readonly heartbeats: number
  readonly gatewayInstances: number
  readonly evaluatedRequests: number
  readonly droppedRecords: number
  readonly droppedRequests: number
  readonly outdatedGateways: number
  readonly silentGateways: number
  readonly gatewayInventoryAvailable: boolean
  readonly lastHeartbeatAt: Date | null
}

export type SafeToEnforceInput = {
  readonly mode: EnrollmentUserKeyAdmin.EnrolledDeviceMode
  readonly now: Date
  readonly reportSince: Date | null
  readonly gatewayWouldRefuseUsers: number
  readonly gatewayWouldRefuseRequests: number
  readonly consoleWouldRefuseUsers: number
  readonly evidence: HeartbeatEvidence
}

const whole = (value: number): number => (Number.isFinite(value) && value > 0 ? Math.floor(value) : 0)

function elapsedMs(now: Date, since: Date | null): number | null {
  return since ? Math.max(0, now.getTime() - since.getTime()) : null
}

function roundedDays(elapsed: number | null): number | null {
  return elapsed === null ? null : Math.round((elapsed / DAY_MS) * 10) / 10
}

function cleanEvidence(evidence: HeartbeatEvidence): DevicePolicyTelemetry.Evidence {
  return {
    heartbeats: whole(evidence.heartbeats),
    gatewayInstances: whole(evidence.gatewayInstances),
    evaluatedRequests: whole(evidence.evaluatedRequests),
    droppedRecords: whole(evidence.droppedRecords),
    droppedRequests: whole(evidence.droppedRequests),
    outdatedGateways: whole(evidence.outdatedGateways),
    silentGateways: whole(evidence.silentGateways),
    gatewayInventoryAvailable: evidence.gatewayInventoryAvailable,
    lastHeartbeatAt: evidence.lastHeartbeatAt?.toISOString() ?? null,
    minimumReportingVersion: GatewayDeviceHeartbeat.REPORTING_VERSION,
  }
}

function insufficientReasons(evidence: DevicePolicyTelemetry.Evidence): DevicePolicyTelemetry.InsufficientReason[] {
  const checks: ReadonlyArray<readonly [DevicePolicyTelemetry.InsufficientReason, boolean]> = [
    ["no_heartbeat", evidence.heartbeats === 0],
    ["no_evaluated_requests", evidence.evaluatedRequests === 0],
    ["dropped_records", evidence.droppedRecords > 0 || evidence.droppedRequests > 0],
    [
      "outdated_gateway",
      evidence.outdatedGateways > 0 || evidence.silentGateways > 0 || !evidence.gatewayInventoryAvailable,
    ],
  ]
  return checks.filter(([, failed]) => failed).map(([reason]) => reason)
}

function stateFor(
  mode: EnrollmentUserKeyAdmin.EnrolledDeviceMode,
  refusing: boolean,
  elapsed: number | null,
  insufficient: readonly DevicePolicyTelemetry.InsufficientReason[],
): DevicePolicyTelemetry.SafeState {
  if (mode === "enforce") return "enforcing"
  if (mode === "off") return "not_reporting"
  if (refusing) return "not_safe"
  if (elapsed === null || elapsed < MINIMUM_REPORT_MS) return "collecting"
  if (insufficient.length > 0) return "insufficient_data"
  return "safe"
}

export function safeToEnforce(input: SafeToEnforceInput): DevicePolicyTelemetry.SafeToEnforce {
  const gatewayWouldRefuseUsers = whole(input.gatewayWouldRefuseUsers)
  const consoleWouldRefuseUsers = whole(input.consoleWouldRefuseUsers)
  const elapsed = elapsedMs(input.now, input.reportSince)
  const evidence = cleanEvidence(input.evidence)
  const insufficient = insufficientReasons(evidence)
  return {
    state: stateFor(input.mode, gatewayWouldRefuseUsers > 0 || consoleWouldRefuseUsers > 0, elapsed, insufficient),
    minimumDays: DevicePolicyTelemetry.MINIMUM_REPORT_DAYS,
    reportSince: input.reportSince?.toISOString() ?? null,
    observedDays: roundedDays(elapsed),
    gatewayWouldRefuseUsers,
    gatewayWouldRefuseRequests: whole(input.gatewayWouldRefuseRequests),
    consoleWouldRefuseUsers,
    insufficient,
    evidence,
  }
}
