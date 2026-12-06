import { describe, expect, it } from "bun:test"
import { safeToEnforce, type HeartbeatEvidence, type SafeToEnforceInput } from "./safe-to-enforce"

const NOW = new Date("2027-02-01T12:00:00.000Z")
const DAY = 86_400_000

const HEALTHY: HeartbeatEvidence = {
  heartbeats: 1008,
  gatewayInstances: 2,
  evaluatedRequests: 52_000,
  droppedRecords: 0,
  droppedRequests: 0,
  outdatedGateways: 0,
  silentGateways: 0,
  gatewayInventoryAvailable: true,
  lastHeartbeatAt: new Date(NOW.getTime() - 60_000),
}

function input(overrides: Partial<SafeToEnforceInput> = {}): SafeToEnforceInput {
  return {
    mode: "report",
    now: NOW,
    reportSince: new Date(NOW.getTime() - 8 * DAY),
    gatewayWouldRefuseUsers: 0,
    gatewayWouldRefuseRequests: 0,
    consoleWouldRefuseUsers: 0,
    evidence: HEALTHY,
    ...overrides,
  }
}

function evidence(overrides: Partial<HeartbeatEvidence>): HeartbeatEvidence {
  return { ...HEALTHY, ...overrides }
}

describe("safeToEnforce", () => {
  it("is safe after a full report window with nobody who would be refused", () => {
    expect(safeToEnforce(input())).toEqual({
      state: "safe",
      minimumDays: 7,
      reportSince: "2027-01-24T12:00:00.000Z",
      observedDays: 8,
      gatewayWouldRefuseUsers: 0,
      gatewayWouldRefuseRequests: 0,
      consoleWouldRefuseUsers: 0,
      insufficient: [],
      evidence: {
        heartbeats: 1008,
        gatewayInstances: 2,
        evaluatedRequests: 52_000,
        droppedRecords: 0,
        droppedRequests: 0,
        outdatedGateways: 0,
        silentGateways: 0,
        gatewayInventoryAvailable: true,
        lastHeartbeatAt: "2027-02-01T11:59:00.000Z",
        minimumReportingVersion: 2,
      },
    })
  })

  it("is not safe while the gateway reports users it would refuse", () => {
    const result = safeToEnforce(input({ gatewayWouldRefuseUsers: 3, gatewayWouldRefuseRequests: 120 }))
    expect(result.state).toBe("not_safe")
    expect(result.gatewayWouldRefuseUsers).toBe(3)
    expect(result.gatewayWouldRefuseRequests).toBe(120)
  })

  it("is not safe while the console reports users it would refuse", () => {
    expect(safeToEnforce(input({ consoleWouldRefuseUsers: 1 })).state).toBe("not_safe")
  })

  it("names a refusal even before the minimum window has passed", () => {
    const early = input({ reportSince: new Date(NOW.getTime() - DAY), gatewayWouldRefuseUsers: 1 })
    expect(safeToEnforce(early).state).toBe("not_safe")
  })

  it("keeps collecting until report mode has run for the minimum window", () => {
    const result = safeToEnforce(input({ reportSince: new Date(NOW.getTime() - 6.5 * DAY) }))
    expect(result.state).toBe("collecting")
    expect(result.observedDays).toBe(6.5)
  })

  it("keeps collecting when the start of report mode is not in the audit trail", () => {
    const result = safeToEnforce(input({ reportSince: null }))
    expect(result.state).toBe("collecting")
    expect(result.observedDays).toBeNull()
    expect(result.reportSince).toBeNull()
  })

  it("treats exactly the minimum window as enough", () => {
    expect(safeToEnforce(input({ reportSince: new Date(NOW.getTime() - 7 * DAY) })).state).toBe("safe")
  })

  it("never calls a start in the future observed time", () => {
    const result = safeToEnforce(input({ reportSince: new Date(NOW.getTime() + DAY) }))
    expect(result.observedDays).toBe(0)
    expect(result.state).toBe("collecting")
  })

  it("reports enforcing and off without judging them", () => {
    expect(safeToEnforce(input({ mode: "enforce", gatewayWouldRefuseUsers: 5 })).state).toBe("enforcing")
    expect(safeToEnforce(input({ mode: "off" })).state).toBe("not_reporting")
  })

  it("clamps impossible counts to zero", () => {
    const result = safeToEnforce(input({ gatewayWouldRefuseUsers: -4, consoleWouldRefuseUsers: Number.NaN }))
    expect(result.gatewayWouldRefuseUsers).toBe(0)
    expect(result.consoleWouldRefuseUsers).toBe(0)
    expect(result.state).toBe("safe")
  })

  it("compares the raw elapsed time with seven days, not a rounded day count", () => {
    const justShort = input({ reportSince: new Date(NOW.getTime() - 7 * DAY + 60_000) })
    const result = safeToEnforce(justShort)
    expect(result.observedDays).toBe(7)
    expect(result.state).toBe("collecting")
  })

  it.each([
    [
      "no heartbeat arrived",
      evidence({ heartbeats: 0, gatewayInstances: 0, evaluatedRequests: 0, lastHeartbeatAt: null }),
      ["no_heartbeat", "no_evaluated_requests"],
    ],
    [
      "the gateways evaluated no request under the policy",
      evidence({ evaluatedRequests: 0 }),
      ["no_evaluated_requests"],
    ],
    ["a record was dropped", evidence({ droppedRecords: 1, droppedRequests: 4 }), ["dropped_records"]],
    ["a request was dropped without a record count", evidence({ droppedRequests: 1 }), ["dropped_records"]],
    ["a gateway predates the reporting", evidence({ outdatedGateways: 1 }), ["outdated_gateway"]],
    ["a gateway polls the console but sends no heartbeat", evidence({ silentGateways: 1 }), ["outdated_gateway"]],
    ["the gateway inventory cannot be read", evidence({ gatewayInventoryAvailable: false }), ["outdated_gateway"]],
  ])("has insufficient data instead of safe when %s", (_name, proof, reasons) => {
    const result = safeToEnforce(input({ evidence: proof }))
    expect(result.state).toBe("insufficient_data")
    expect(result.insufficient).toEqual(reasons as never)
  })

  it("still names a refusal when the evidence is incomplete", () => {
    const result = safeToEnforce(input({ gatewayWouldRefuseUsers: 1, evidence: evidence({ heartbeats: 0 }) }))
    expect(result.state).toBe("not_safe")
    expect(result.insufficient).toContain("no_heartbeat")
  })

  it("keeps collecting before the minimum window even without evidence", () => {
    const early = input({ reportSince: new Date(NOW.getTime() - DAY), evidence: evidence({ heartbeats: 0 }) })
    expect(safeToEnforce(early).state).toBe("collecting")
  })

  it("clamps impossible evidence counts to zero", () => {
    const result = safeToEnforce(input({ evidence: evidence({ droppedRecords: Number.NaN, outdatedGateways: -2 }) }))
    expect(result.evidence.droppedRecords).toBe(0)
    expect(result.evidence.outdatedGateways).toBe(0)
    expect(result.state).toBe("safe")
  })
})
