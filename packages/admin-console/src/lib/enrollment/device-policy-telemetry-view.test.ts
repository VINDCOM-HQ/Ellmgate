import { describe, expect, it } from "bun:test"
import type { DevicePolicyTelemetry } from "@vindcom/platform-core/schemas/device-policy-telemetry"
import {
  categoryLabel,
  categoryRows,
  clientLabel,
  deviceStatusBadge,
  evidenceSummary,
  insufficientSteps,
  safeVerdict,
  windowLabel,
} from "./device-policy-telemetry-view"

const CATEGORIES = ["no_assertion", "bad_signature", "revoked", "stale", "not_attested"] as const

function window(name: DevicePolicyTelemetry.Window, requests: number): DevicePolicyTelemetry.WindowSummary {
  return {
    window: name,
    requests,
    users: 1,
    devices: 0,
    refusedRequests: 0,
    wouldRefuseRequests: requests,
    categories: CATEGORIES.map((category) => ({
      category,
      requests: category === "no_assertion" ? requests : 0,
      users: category === "no_assertion" ? 1 : 0,
      devices: 0,
    })),
  }
}

function safe(overrides: Partial<DevicePolicyTelemetry.SafeToEnforce>): DevicePolicyTelemetry.SafeToEnforce {
  return {
    state: "safe",
    minimumDays: 7,
    reportSince: "2027-01-20T00:00:00.000Z",
    observedDays: 9,
    gatewayWouldRefuseUsers: 0,
    gatewayWouldRefuseRequests: 0,
    consoleWouldRefuseUsers: 0,
    insufficient: [],
    evidence: {
      heartbeats: 2016,
      gatewayInstances: 2,
      evaluatedRequests: 9000,
      droppedRecords: 0,
      droppedRequests: 0,
      outdatedGateways: 0,
      silentGateways: 0,
      gatewayInventoryAvailable: true,
      lastHeartbeatAt: "2027-02-01T11:55:00.000Z",
      minimumReportingVersion: 2,
    },
    ...overrides,
  }
}

describe("device policy telemetry view", () => {
  it("labels every category and window", () => {
    for (const category of CATEGORIES) expect(categoryLabel(category).length).toBeGreaterThan(3)
    expect(categoryLabel("no_assertion")).toContain("No assertion")
    expect(windowLabel("24h")).toBe("24 hours")
    expect(windowLabel("7d")).toBe("7 days")
    expect(windowLabel("30d")).toBe("30 days")
  })

  it("lays out one row per category with each window's requests and users", () => {
    const rows = categoryRows([window("24h", 2), window("7d", 9), window("30d", 40)])
    expect(rows).toHaveLength(CATEGORIES.length)
    expect(rows[0]).toEqual({
      category: "no_assertion",
      label: categoryLabel("no_assertion"),
      cells: [
        { window: "24h", requests: 2, users: 1 },
        { window: "7d", requests: 9, users: 1 },
        { window: "30d", requests: 40, users: 1 },
      ],
    })
    expect(rows[1]?.cells.every((cell) => cell.requests === 0)).toBe(true)
  })

  it("says safe only for the safe state and explains every other state", () => {
    expect(safeVerdict(safe({})).badge).toEqual({ label: "Safe to enforce", className: "badge badge-green" })
    expect(safeVerdict(safe({})).detail).toContain("9 days")
    const notSafe = safeVerdict(safe({ state: "not_safe", gatewayWouldRefuseUsers: 3, consoleWouldRefuseUsers: 1 }))
    expect(notSafe.badge.className).toBe("badge badge-red")
    expect(notSafe.detail).toContain("3 users at the gateway")
    expect(notSafe.detail).toContain("1 user at the console")
    const collecting = safeVerdict(safe({ state: "collecting", observedDays: 2.5 }))
    expect(collecting.badge.className).toBe("badge badge-amber")
    expect(collecting.detail).toContain("2.5 of 7 days")
    expect(safeVerdict(safe({ state: "collecting", observedDays: null, reportSince: null })).detail).toContain(
      "audit trail",
    )
    expect(safeVerdict(safe({ state: "not_reporting" })).detail).toContain("Report only")
    expect(safeVerdict(safe({ state: "enforcing" })).badge.label).toBe("Enforcing")
  })

  it("names device states and client issuers in the console's words", () => {
    expect(deviceStatusBadge("active").label).toBe("Active")
    expect(deviceStatusBadge("unenrolled").className).toBe("badge badge-amber")
    expect(deviceStatusBadge("revoked").className).toBe("badge badge-red")
    expect(deviceStatusBadge("unknown").label).toBe("Not found")
    expect(clientLabel({ issuer: "local", clientId: "ellmgate-tui" })).toBe("ellmgate-tui (console sign-in)")
    expect(clientLabel({ issuer: "enterprise", clientId: "ellmgate-tui" })).toBe("ellmgate-tui (enterprise SSO)")
  })

  it("explains insufficient data and suggests a next step for each reason", () => {
    const verdict = safeVerdict(
      safe({ state: "insufficient_data", insufficient: ["no_heartbeat", "no_evaluated_requests"] }),
    )
    expect(verdict.badge).toEqual({ label: "Insufficient data", className: "badge badge-amber" })
    expect(verdict.detail).toContain("cannot show")
    const steps = insufficientSteps(
      safe({
        state: "insufficient_data",
        insufficient: ["no_heartbeat", "no_evaluated_requests", "dropped_records", "outdated_gateway"],
        evidence: { ...safe({}).evidence, droppedRecords: 3, droppedRequests: 12, outdatedGateways: 1 },
      }),
    )
    expect(steps.map((step) => step.reason)).toEqual([
      "no_heartbeat",
      "no_evaluated_requests",
      "dropped_records",
      "outdated_gateway",
    ])
    for (const step of steps) {
      expect(step.problem.length).toBeGreaterThan(10)
      expect(step.nextStep.length).toBeGreaterThan(10)
    }
    expect(steps[0]?.nextStep).toContain("Upgrade")
    expect(steps[2]?.problem).toContain("3 records (12 requests)")
    expect(steps[3]?.problem).toContain("1 gateway")
    expect(insufficientSteps(safe({}))).toEqual([])
  })

  it("summarises the gateway evidence behind the verdict", () => {
    expect(evidenceSummary(safe({}).evidence)).toBe(
      "2 gateways sent 2016 heartbeats in the last 7 days, covering 9000 requests in report mode. Nothing was dropped.",
    )
    expect(
      evidenceSummary({ ...safe({}).evidence, heartbeats: 0, gatewayInstances: 0, evaluatedRequests: 0 }),
    ).toContain("No gateway heartbeat")
    expect(evidenceSummary({ ...safe({}).evidence, droppedRecords: 1, droppedRequests: 1 })).toContain(
      "1 record (1 request) dropped",
    )
  })

  it("names gateways that poll without a heartbeat and an unreadable gateway list", () => {
    const silent = insufficientSteps(
      safe({
        state: "insufficient_data",
        insufficient: ["outdated_gateway"],
        evidence: { ...safe({}).evidence, silentGateways: 2 },
      }),
    )
    expect(silent[0]?.problem).toContain("2 gateways polled the console in the last 10 minutes without a heartbeat")
    const unknown = insufficientSteps(
      safe({
        state: "insufficient_data",
        insufficient: ["outdated_gateway"],
        evidence: { ...safe({}).evidence, gatewayInventoryAvailable: false },
      }),
    )
    expect(unknown[0]?.problem).toContain("could not read which gateways")
  })
})
