import { describe, expect, it } from "bun:test"
import { DevicePolicyTelemetry } from "./device-policy-telemetry"
import { GatewayDeviceRefusals } from "./gateway-device-refusals"

function summary(window: DevicePolicyTelemetry.Window): DevicePolicyTelemetry.WindowSummary {
  return {
    window,
    requests: 1,
    users: 1,
    devices: 0,
    refusedRequests: 1,
    wouldRefuseRequests: 0,
    categories: GatewayDeviceRefusals.CATEGORIES.map((category) => ({ category, requests: 0, users: 0, devices: 0 })),
  }
}

const REPORT: DevicePolicyTelemetry.Report = {
  generatedAt: "2027-02-01T12:00:00.000Z",
  mode: "report",
  windows: [summary("24h"), summary("7d"), summary("30d")],
  top: {
    window: "7d",
    devices: [],
    clients: [{ issuer: "local", clientId: "ellmgate-desktop", requests: 1, users: 1 }],
    flags: { scannedDevices: 0, cloneSuspectedDevices: 0, unenrolledDevices: 0 },
  },
  safeToEnforce: {
    state: "collecting",
    minimumDays: 7,
    reportSince: null,
    observedDays: null,
    gatewayWouldRefuseUsers: 0,
    gatewayWouldRefuseRequests: 0,
    consoleWouldRefuseUsers: 0,
    insufficient: [],
    evidence: {
      heartbeats: 0,
      gatewayInstances: 0,
      evaluatedRequests: 0,
      droppedRecords: 0,
      droppedRequests: 0,
      outdatedGateways: 0,
      silentGateways: 0,
      gatewayInventoryAvailable: true,
      lastHeartbeatAt: null,
      minimumReportingVersion: 2,
    },
  },
}

describe("DevicePolicyTelemetry", () => {
  it("defaults the top-list window to seven days and accepts each window", () => {
    expect(DevicePolicyTelemetry.Query.parse({})).toEqual({ window: "7d" })
    for (const window of DevicePolicyTelemetry.WINDOWS) {
      expect(DevicePolicyTelemetry.Query.parse({ window })).toEqual({ window })
    }
  })

  it.each([
    ["an unknown window", { window: "90d" }],
    ["an unknown parameter", { window: "7d", tenantId: "x" }],
    ["a non-string window", { window: 7 }],
  ])("refuses %s", (_name, value) => {
    expect(DevicePolicyTelemetry.Query.safeParse(value).success).toBe(false)
  })

  it("keeps the window hours and the minimum report window consistent", () => {
    expect(DevicePolicyTelemetry.WINDOW_HOURS["7d"]).toBe(DevicePolicyTelemetry.MINIMUM_REPORT_DAYS * 24)
  })

  it("accepts a complete report and refuses one missing a window or carrying extra fields", () => {
    expect(DevicePolicyTelemetry.Report.safeParse(REPORT).success).toBe(true)
    expect(DevicePolicyTelemetry.Report.safeParse({ ...REPORT, windows: REPORT.windows.slice(1) }).success).toBe(false)
    expect(DevicePolicyTelemetry.Report.safeParse({ ...REPORT, tenantId: "x" }).success).toBe(false)
    const badClient = {
      ...REPORT,
      top: { ...REPORT.top, clients: [{ issuer: "local", clientId: "a b", requests: 1, users: 1 }] },
    }
    expect(DevicePolicyTelemetry.Report.safeParse(badClient).success).toBe(false)
  })

  it("offers insufficient data as a verdict and names why", () => {
    expect(DevicePolicyTelemetry.SAFE_STATES).toContain("insufficient_data")
    const reasons: string[] = [...DevicePolicyTelemetry.INSUFFICIENT_REASONS]
    expect(reasons.sort()).toEqual(
      ["dropped_records", "no_evaluated_requests", "no_heartbeat", "outdated_gateway"].sort(),
    )
    const insufficient = {
      ...REPORT,
      safeToEnforce: {
        ...REPORT.safeToEnforce,
        state: "insufficient_data",
        insufficient: ["no_heartbeat", "dropped_records"],
      },
    }
    expect(DevicePolicyTelemetry.Report.safeParse(insufficient).success).toBe(true)
    const unknownReason = {
      ...REPORT,
      safeToEnforce: { ...REPORT.safeToEnforce, insufficient: ["because"] },
    }
    expect(DevicePolicyTelemetry.Report.safeParse(unknownReason).success).toBe(false)
    const negative = {
      ...REPORT,
      safeToEnforce: {
        ...REPORT.safeToEnforce,
        evidence: { ...REPORT.safeToEnforce.evidence, droppedRecords: -1 },
      },
    }
    expect(DevicePolicyTelemetry.Report.safeParse(negative).success).toBe(false)
    const silentNegative = {
      ...REPORT,
      safeToEnforce: {
        ...REPORT.safeToEnforce,
        evidence: { ...REPORT.safeToEnforce.evidence, silentGateways: -1 },
      },
    }
    expect(DevicePolicyTelemetry.Report.safeParse(silentNegative).success).toBe(false)
  })
})
