import { z } from "zod"

const Count = z.number().int().nonnegative()

export const DeviceReportingEntry = z.object({
  deviceId: z.string().min(1),
  agentType: z.string(),
  delivery: z.enum(["records", "reports"]),
  lastSequence: Count.nullable(),
  lastRecordAt: z.string().nullable(),
  lastReportAt: z.string().nullable(),
  reportedRecords: Count,
  integrityAlerts: Count,
  findings: Count,
  lastFinding: z.string().nullable(),
  lastFindingAt: z.string().nullable(),
  silent: z.boolean(),
})
export type DeviceReportingEntry = z.infer<typeof DeviceReportingEntry>

export const DeviceReporting = z.object({
  devices: z.array(DeviceReportingEntry),
  summary: z.object({ devices: Count, reportingByOsLog: Count, silent: Count, withFindings: Count }),
  truncated: z.boolean(),
})
export type DeviceReporting = z.infer<typeof DeviceReporting>

export const SHORT_DEVICE_ID_LENGTH = 12

const CLIENTS: Readonly<Record<string, string>> = { tui: "TUI", desktop: "Desktop", vscode: "VS Code" }

const FINDINGS: Readonly<Record<string, string>> = {
  chain_break: "Chain break",
  key_changed: "Signing key changed",
  report_gap: "Report gap",
  report_unverified: "Unverified report",
}

export type DeviceBadge = { readonly label: string; readonly className: string }

export function readDeviceReporting(body: unknown): DeviceReporting | null {
  const parsed = z.object({ data: DeviceReporting }).safeParse(body)
  return parsed.success ? parsed.data.data : null
}

export function shortDeviceId(deviceId: string): string {
  return deviceId.length > SHORT_DEVICE_ID_LENGTH ? `${deviceId.slice(0, SHORT_DEVICE_ID_LENGTH)}…` : deviceId
}

export function clientLabel(agentType: string): string {
  return CLIENTS[agentType] ?? agentType
}

export function deliveryLabel(delivery: DeviceReportingEntry["delivery"]): string {
  return delivery === "reports" ? "OS log reports" : "Records"
}

export function deliveryBadge(entry: DeviceReportingEntry): DeviceBadge {
  return entry.delivery === "reports"
    ? { label: deliveryLabel(entry.delivery), className: "badge badge-cyan" }
    : { label: deliveryLabel(entry.delivery), className: "badge badge-gray" }
}

export function lastSeenAt(entry: DeviceReportingEntry): string | null {
  return entry.delivery === "reports"
    ? (entry.lastReportAt ?? entry.lastRecordAt)
    : (entry.lastRecordAt ?? entry.lastReportAt)
}

export function lastSeenText(entry: DeviceReportingEntry): string {
  const at = lastSeenAt(entry)
  return at ? new Date(at).toLocaleString("en-AU") : "Never"
}

export function findingLabel(finding: string | null): string | null {
  if (finding === null) return null
  return FINDINGS[finding] ?? finding
}

export function silentBadge(entry: DeviceReportingEntry): DeviceBadge | null {
  return entry.silent ? { label: "Silent over 24 hours", className: "badge badge-amber" } : null
}

export function lastFindingText(entry: DeviceReportingEntry): string | null {
  const label = findingLabel(entry.lastFinding)
  if (entry.findings === 0 || label === null) return null
  const at = entry.lastFindingAt ? `, ${new Date(entry.lastFindingAt).toLocaleString("en-AU")}` : ""
  return `Last: ${label}${at}`
}

export type DeviceAttention = "findings" | "silent"

export function attentionOf(entry: DeviceReportingEntry): DeviceAttention | null {
  if (entry.findings > 0 || entry.integrityAlerts > 0) return "findings"
  return entry.silent ? "silent" : null
}

export function reportingSummaryText(report: DeviceReporting): string {
  const { summary } = report
  const devices = `${summary.devices.toLocaleString("en-AU")} ${summary.devices === 1 ? "device" : "devices"}`
  const base = `${devices}: ${summary.reportingByOsLog.toLocaleString("en-AU")} report through the OS log, ${summary.silent.toLocaleString("en-AU")} silent for more than 24 hours, ${summary.withFindings.toLocaleString("en-AU")} with findings.`
  return report.truncated ? `${base} Only the most recently active devices are listed.` : base
}
