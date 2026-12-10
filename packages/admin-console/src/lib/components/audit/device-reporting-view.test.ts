import { describe, expect, it } from "bun:test"
import {
  attentionOf,
  clientLabel,
  deliveryBadge,
  lastFindingText,
  lastSeenAt,
  readDeviceReporting,
  reportingSummaryText,
  shortDeviceId,
  silentBadge,
  type DeviceReportingEntry,
} from "./device-reporting-view"

function entry(overrides: Partial<DeviceReportingEntry> = {}): DeviceReportingEntry {
  return {
    deviceId: "0123456789abcdef",
    agentType: "desktop",
    delivery: "reports",
    lastSequence: 41,
    lastRecordAt: "2026-12-01T00:00:00.000Z",
    lastReportAt: "2026-12-09T11:00:00.000Z",
    reportedRecords: 42,
    integrityAlerts: 0,
    findings: 0,
    lastFinding: null,
    lastFindingAt: null,
    silent: false,
    ...overrides,
  }
}

const REPORT = {
  devices: [entry()],
  summary: { devices: 3, reportingByOsLog: 2, silent: 1, withFindings: 1 },
  truncated: false,
}

describe("readDeviceReporting", () => {
  it("reads the report and refuses one outside the contract", () => {
    expect(readDeviceReporting({ data: REPORT })).toEqual(REPORT)
    expect(readDeviceReporting({ data: { ...REPORT, devices: [{ deviceId: "x" }] } })).toBeNull()
    expect(readDeviceReporting({})).toBeNull()
  })
})

describe("device reporting rows", () => {
  it("shortens the device id and names the client", () => {
    expect(shortDeviceId("0123456789abcdef")).toBe("0123456789ab…")
    expect(shortDeviceId("short")).toBe("short")
    expect(clientLabel("vscode")).toBe("VS Code")
    expect(clientLabel("tui")).toBe("TUI")
    expect(clientLabel("other")).toBe("other")
  })

  it("shows OS log reports apart from records and takes the matching last time", () => {
    expect(deliveryBadge(entry())).toEqual({ label: "OS log reports", className: "badge badge-cyan" })
    expect(deliveryBadge(entry({ delivery: "records" }))).toEqual({ label: "Records", className: "badge badge-gray" })
    expect(lastSeenAt(entry())).toBe("2026-12-09T11:00:00.000Z")
    expect(lastSeenAt(entry({ delivery: "records" }))).toBe("2026-12-01T00:00:00.000Z")
    expect(lastSeenAt(entry({ lastReportAt: null }))).toBe("2026-12-01T00:00:00.000Z")
  })

  it("highlights silent devices and devices with findings", () => {
    expect(silentBadge(entry({ silent: true }))?.label).toBe("Silent over 24 hours")
    expect(silentBadge(entry())).toBeNull()
    expect(attentionOf(entry())).toBeNull()
    expect(attentionOf(entry({ silent: true }))).toBe("silent")
    expect(attentionOf(entry({ silent: true, findings: 1 }))).toBe("findings")
    expect(attentionOf(entry({ integrityAlerts: 2 }))).toBe("findings")
  })

  it("names the last finding", () => {
    expect(lastFindingText(entry())).toBeNull()
    expect(lastFindingText(entry({ findings: 2, lastFinding: "report_gap" }))).toBe("Last: Report gap")
    expect(lastFindingText(entry({ findings: 1, lastFinding: "report_unverified" }))).toBe("Last: Unverified report")
    expect(
      lastFindingText(entry({ findings: 1, lastFinding: "key_changed", lastFindingAt: "2026-12-01T00:00:00.000Z" })),
    ).toContain("Last: Signing key changed, ")
  })

  it("summarises the fleet and says when the list was cut", () => {
    expect(reportingSummaryText(REPORT)).toBe(
      "3 devices: 2 report through the OS log, 1 silent for more than 24 hours, 1 with findings.",
    )
    expect(reportingSummaryText({ ...REPORT, truncated: true })).toContain("Only the most recently active devices")
  })
})
