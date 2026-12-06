import z from "zod"
import { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"
import { GatewayDeviceHeartbeat } from "@vindcom/platform-core/schemas/gateway-device-heartbeat"
import { GatewayDeviceRefusals } from "@vindcom/platform-core/schemas/gateway-device-refusals"

export namespace DevicePolicyTelemetry {
  export const WINDOWS = ["24h", "7d", "30d"] as const
  export const Window = z.enum(WINDOWS)
  export type Window = z.infer<typeof Window>

  export const WINDOW_HOURS: Readonly<Record<Window, number>> = { "24h": 24, "7d": 168, "30d": 720 }
  export const DEFAULT_TOP_WINDOW: Window = "7d"
  export const TOP_LIMIT = 10
  export const FLAG_SCAN_LIMIT = 500
  export const MINIMUM_REPORT_DAYS = 7

  export const SAFE_STATES = [
    "safe",
    "not_safe",
    "collecting",
    "insufficient_data",
    "not_reporting",
    "enforcing",
  ] as const
  export const SafeState = z.enum(SAFE_STATES)
  export type SafeState = z.infer<typeof SafeState>

  export const DEVICE_STATUSES = [...EnrollmentToken.ActivationStatus.options, "unknown"] as const
  export const DeviceStatus = z.enum(DEVICE_STATUSES)
  export type DeviceStatus = z.infer<typeof DeviceStatus>

  export const Query = z.strictObject({ window: Window.default(DEFAULT_TOP_WINDOW) })
  export type Query = z.infer<typeof Query>

  const Count = z.number().int().min(0)
  const Instant = z.string().datetime()

  export const CategoryCount = z.strictObject({
    category: GatewayDeviceRefusals.Category,
    requests: Count,
    users: Count,
    devices: Count,
  })
  export type CategoryCount = z.infer<typeof CategoryCount>

  export const WindowSummary = z.strictObject({
    window: Window,
    requests: Count,
    users: Count,
    devices: Count,
    refusedRequests: Count,
    wouldRefuseRequests: Count,
    categories: z.array(CategoryCount).length(GatewayDeviceRefusals.CATEGORIES.length),
  })
  export type WindowSummary = z.infer<typeof WindowSummary>

  export const TopDevice = z.strictObject({
    enrollmentId: z.string().uuid(),
    requests: Count,
    users: Count,
    lastSeenAt: Instant,
    categories: z.array(GatewayDeviceRefusals.Category),
    status: DeviceStatus,
    reportedHostname: z.string().max(255).nullable(),
    possibleClone: z.boolean(),
  })
  export type TopDevice = z.infer<typeof TopDevice>

  export const TopClient = z.strictObject({
    issuer: GatewayDeviceRefusals.ClientIssuer,
    clientId: GatewayDeviceRefusals.Client.shape.clientId,
    requests: Count,
    users: Count,
  })
  export type TopClient = z.infer<typeof TopClient>

  export const Flags = z.strictObject({
    scannedDevices: Count,
    cloneSuspectedDevices: Count,
    unenrolledDevices: Count,
  })
  export type Flags = z.infer<typeof Flags>

  export const INSUFFICIENT_REASONS = [
    "no_heartbeat",
    "no_evaluated_requests",
    "dropped_records",
    "outdated_gateway",
  ] as const
  export const InsufficientReason = z.enum(INSUFFICIENT_REASONS)
  export type InsufficientReason = z.infer<typeof InsufficientReason>

  export const Evidence = z.strictObject({
    heartbeats: Count,
    gatewayInstances: Count,
    evaluatedRequests: Count,
    droppedRecords: Count,
    droppedRequests: Count,
    outdatedGateways: Count,
    silentGateways: Count,
    gatewayInventoryAvailable: z.boolean(),
    lastHeartbeatAt: Instant.nullable(),
    minimumReportingVersion: z.literal(GatewayDeviceHeartbeat.REPORTING_VERSION),
  })
  export type Evidence = z.infer<typeof Evidence>

  export const SafeToEnforce = z.strictObject({
    state: SafeState,
    minimumDays: z.number().int().min(1),
    reportSince: Instant.nullable(),
    observedDays: z.number().min(0).nullable(),
    gatewayWouldRefuseUsers: Count,
    gatewayWouldRefuseRequests: Count,
    consoleWouldRefuseUsers: Count,
    insufficient: z.array(InsufficientReason).max(INSUFFICIENT_REASONS.length),
    evidence: Evidence,
  })
  export type SafeToEnforce = z.infer<typeof SafeToEnforce>

  export const Report = z.strictObject({
    generatedAt: Instant,
    mode: EnrollmentUserKeyAdmin.EnrolledDeviceMode,
    windows: z.array(WindowSummary).length(WINDOWS.length),
    top: z.strictObject({
      window: Window,
      devices: z.array(TopDevice).max(TOP_LIMIT),
      clients: z.array(TopClient).max(TOP_LIMIT),
      flags: Flags,
    }),
    safeToEnforce: SafeToEnforce,
  })
  export type Report = z.infer<typeof Report>
}
