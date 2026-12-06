import { DevicePolicyTelemetry } from "@vindcom/platform-core/schemas/device-policy-telemetry"
import { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import { GatewayDeviceRefusals } from "@vindcom/platform-core/schemas/gateway-device-refusals"

type Window = DevicePolicyTelemetry.Window

export const MEASURES = ["requests", "users", "devices"] as const
export const TOTAL_MEASURES = [...MEASURES, "refused", "wouldRefuse", "wouldRefuseUsers"] as const

export type Measure = (typeof MEASURES)[number]
export type TotalMeasure = (typeof TOTAL_MEASURES)[number]

export const columnName = (window: Window, measure: TotalMeasure): string => `w${window}_${measure}`

export type CategoryRow = Readonly<Record<string, unknown>>
export type TotalsRow = Readonly<Record<string, unknown>>

export type TopDeviceRow = {
  readonly enrollmentId: string
  readonly requests: unknown
  readonly users: unknown
  readonly lastSeenAt: Date | string
  readonly categories: readonly string[] | null
}

export type ClientRow = {
  readonly issuer: string | null
  readonly clientId: string | null
  readonly requests: unknown
  readonly users: unknown
}

export type DeviceInfo = {
  readonly status: EnrollmentToken.ActivationStatus
  readonly hostname: string | null
}

const MAX_HOSTNAME = 255

export function count(value: unknown): number {
  const parsed =
    typeof value === "number" ? value : typeof value === "string" || typeof value === "bigint" ? Number(value) : 0
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0
}

function categoryCounts(rows: readonly CategoryRow[], window: Window): DevicePolicyTelemetry.CategoryCount[] {
  return GatewayDeviceRefusals.CATEGORIES.map((category) => {
    const row = rows.find((candidate) => candidate.category === category)
    return {
      category,
      requests: count(row?.[columnName(window, "requests")] ?? 0),
      users: count(row?.[columnName(window, "users")] ?? 0),
      devices: count(row?.[columnName(window, "devices")] ?? 0),
    }
  })
}

export function summariseWindows(
  rows: readonly CategoryRow[],
  totals: TotalsRow | undefined,
): DevicePolicyTelemetry.WindowSummary[] {
  const total = (window: Window, measure: TotalMeasure) => count(totals?.[columnName(window, measure)] ?? 0)
  return DevicePolicyTelemetry.WINDOWS.map((window) => ({
    window,
    requests: total(window, "requests"),
    users: total(window, "users"),
    devices: total(window, "devices"),
    refusedRequests: total(window, "refused"),
    wouldRefuseRequests: total(window, "wouldRefuse"),
    categories: categoryCounts(rows, window),
  }))
}

function instant(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString()
}

function hostname(value: string | null | undefined): string | null {
  return value ? value.slice(0, MAX_HOSTNAME) : null
}

function topDevice(
  row: TopDeviceRow,
  devices: ReadonlyMap<string, DeviceInfo>,
  clones: ReadonlySet<string>,
): DevicePolicyTelemetry.TopDevice {
  const info = devices.get(row.enrollmentId)
  return {
    enrollmentId: row.enrollmentId,
    requests: count(row.requests),
    users: count(row.users),
    lastSeenAt: instant(row.lastSeenAt),
    categories: GatewayDeviceRefusals.CATEGORIES.filter((category) => (row.categories ?? []).includes(category)),
    status: info?.status ?? "unknown",
    reportedHostname: hostname(info?.hostname),
    possibleClone: clones.has(row.enrollmentId),
  }
}

export function summariseDevices(
  rows: readonly TopDeviceRow[],
  devices: ReadonlyMap<string, DeviceInfo>,
  clones: ReadonlySet<string>,
): { devices: DevicePolicyTelemetry.TopDevice[]; flags: DevicePolicyTelemetry.Flags } {
  const scanned = rows.slice(0, DevicePolicyTelemetry.FLAG_SCAN_LIMIT)
  return {
    devices: scanned.slice(0, DevicePolicyTelemetry.TOP_LIMIT).map((row) => topDevice(row, devices, clones)),
    flags: {
      scannedDevices: scanned.length,
      cloneSuspectedDevices: scanned.filter((row) => clones.has(row.enrollmentId)).length,
      unenrolledDevices: scanned.filter((row) => devices.get(row.enrollmentId)?.status === "unenrolled").length,
    },
  }
}

export function summariseClients(rows: readonly ClientRow[]): DevicePolicyTelemetry.TopClient[] {
  return rows
    .flatMap((row) => {
      const client = GatewayDeviceRefusals.Client.safeParse({ issuer: row.issuer, clientId: row.clientId })
      return client.success
        ? [
            {
              issuer: client.data.issuer,
              clientId: client.data.clientId,
              requests: count(row.requests),
              users: count(row.users),
            },
          ]
        : []
    })
    .slice(0, DevicePolicyTelemetry.TOP_LIMIT)
}
