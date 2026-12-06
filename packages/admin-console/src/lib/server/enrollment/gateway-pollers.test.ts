import { describe, expect, it } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { bindRequestClientAddress } from "#lib/server/client-address.ts"
import {
  DEVICE_ENFORCEMENT_CAPABILITY,
  GATEWAY_POLLER_TTL_SECONDS,
  GATEWAY_POLLERS_LISTED,
  allRecentPollersEnforce,
  listedPollers,
  allRecentPollersSupportReport,
  allRecentPollersSupportLogging,
  MANAGED_LOGGING_CAPABILITY,
  pollersMissingManagedLogging,
  pollerIdentity,
  REPORT_MODE_CAPABILITY,
  recentPollers,
} from "./gateway-pollers"

const NOW = Date.parse("2027-01-15T08:00:00.000Z")
const REPLICA = "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c2d"

function request(headers: Record<string, string>): Request {
  const built = new Request("https://console.example.com/internal/v1/gateway/trusted-issuers", { headers })
  bindRequestClientAddress(built, "198.51.100.4")
  return built
}

describe("pollerIdentity", () => {
  it("reads the replica id and capabilities a gateway advertising only device-assertion-v1 sends", () => {
    expect(
      pollerIdentity(
        request({
          "x-ellmgate-gateway-replica": REPLICA,
          "x-ellmgate-gateway-capabilities": "device-assertion-v1",
        }),
      ),
    ).toEqual({ replica: REPLICA, capabilities: [DEVICE_ENFORCEMENT_CAPABILITY] })
  })

  it("reads a replica that advertises no capabilities as an empty list", () => {
    expect(pollerIdentity(request({ "x-ellmgate-gateway-replica": REPLICA }))).toEqual({
      replica: REPLICA,
      capabilities: [],
    })
  })

  function refusedPath(headers: Record<string, string>): string | undefined {
    try {
      pollerIdentity(request(headers))
      return undefined
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError)
      const refusal = error as ApiError
      expect(refusal.status).toBe(400)
      expect(refusal.code).toBe("invalid_request")
      const issues = (refusal.details as { issues: { path: string }[] }).issues
      return issues[0]?.path
    }
  }

  it("refuses a poll without a replica id", () => {
    expect(refusedPath({})).toBe("x-ellmgate-gateway-replica")
  })

  it("refuses a malformed replica id", () => {
    expect(refusedPath({ "x-ellmgate-gateway-replica": "not a uuid" })).toBe("x-ellmgate-gateway-replica")
  })

  it("refuses a malformed or oversized capability list", () => {
    expect(
      refusedPath({
        "x-ellmgate-gateway-replica": REPLICA,
        "x-ellmgate-gateway-capabilities": "DEVICE ASSERTION,<script>",
      }),
    ).toBe("x-ellmgate-gateway-capabilities")
    expect(
      refusedPath({
        "x-ellmgate-gateway-replica": REPLICA,
        "x-ellmgate-gateway-capabilities": Array.from({ length: 9 }, (_, index) => `cap-${index}`).join(","),
      }),
    ).toBe("x-ellmgate-gateway-capabilities")
  })
})

describe("recent pollers", () => {
  const poller = (replica: string, ageSeconds: number, capabilities: string[]) => ({
    replica,
    capabilities,
    lastSeenMs: NOW - ageSeconds * 1000,
  })

  it("keeps only pollers seen within the time to live", () => {
    const recent = recentPollers([poller("a", 10, []), poller("b", GATEWAY_POLLER_TTL_SECONDS + 1, [])], NOW)
    expect(recent.map((entry) => entry.replica)).toEqual(["a"])
  })

  it("confirms enforcement only when every recent poller has the capability", () => {
    const capable = poller(REPLICA, 5, [DEVICE_ENFORCEMENT_CAPABILITY])
    expect(allRecentPollersEnforce([capable], NOW)).toBe(true)
    expect(allRecentPollersEnforce([capable, poller("legacy:x", 30, [])], NOW)).toBe(false)
    expect(allRecentPollersEnforce([capable, poller("legacy:x", GATEWAY_POLLER_TTL_SECONDS + 5, [])], NOW)).toBe(true)
    expect(allRecentPollersEnforce([], NOW)).toBe(false)
  })
})

describe("report mode capability", () => {
  const poller = (replica: string, ageSeconds: number, capabilities: string[]) => ({
    replica,
    capabilities,
    lastSeenMs: NOW - ageSeconds * 1000,
  })
  const PRE_REPORT_MODE_CAPABILITIES = [DEVICE_ENFORCEMENT_CAPABILITY, "bot-delegation-v1"]
  const REPORT_MODE_CAPABILITIES_SET = [...PRE_REPORT_MODE_CAPABILITIES, REPORT_MODE_CAPABILITY]

  it("is the capability gateways that understand the device policy mode advertise", () => {
    expect(REPORT_MODE_CAPABILITY).toBe("device-policy-report-v1")
  })

  it("is supported only when every gateway seen in the last ten minutes advertises it", () => {
    expect(allRecentPollersSupportReport([poller(REPLICA, 30, REPORT_MODE_CAPABILITIES_SET)], NOW)).toBe(true)
    expect(
      allRecentPollersSupportReport(
        [poller(REPLICA, 30, REPORT_MODE_CAPABILITIES_SET), poller("legacy:x", 30, [])],
        NOW,
      ),
    ).toBe(false)
    expect(
      allRecentPollersSupportReport(
        [poller(REPLICA, 30, REPORT_MODE_CAPABILITIES_SET), poller("older:replica", 599, PRE_REPORT_MODE_CAPABILITIES)],
        NOW,
      ),
    ).toBe(false)
    expect(
      allRecentPollersSupportReport(
        [
          poller(REPLICA, 30, REPORT_MODE_CAPABILITIES_SET),
          poller("older:replica", GATEWAY_POLLER_TTL_SECONDS + 5, PRE_REPORT_MODE_CAPABILITIES),
        ],
        NOW,
      ),
    ).toBe(true)
    expect(allRecentPollersSupportReport([], NOW)).toBe(false)
  })
})

describe("listed pollers", () => {
  const poller = (replica: string, ageSeconds: number, capabilities: string[]) => ({
    replica,
    capabilities,
    lastSeenMs: NOW - ageSeconds * 1000,
  })
  const CAPABLE = [DEVICE_ENFORCEMENT_CAPABILITY, REPORT_MODE_CAPABILITY]

  it("lists at most the readiness schema's 64 pollers when more replicas polled within the time to live", () => {
    const pollers = Array.from({ length: 70 }, (_, index) => poller(`replica-${index}`, index, CAPABLE))
    const listed = listedPollers(pollers)
    expect(GATEWAY_POLLERS_LISTED).toBe(64)
    expect(listed).toHaveLength(64)
    expect(listed.map((entry) => entry.replica)).toEqual(pollers.slice(0, 64).map((entry) => entry.replica))
  })

  it("lists a poller that lacks a capability before newer capable ones, so the list never hides it", () => {
    const pollers = [
      ...Array.from({ length: 70 }, (_, index) => poller(`replica-${index}`, index, CAPABLE)),
      poller("legacy-enforcing", 500, [DEVICE_ENFORCEMENT_CAPABILITY]),
      poller("legacy-plain", 590, []),
    ]
    const listed = listedPollers(pollers)
    expect(listed).toHaveLength(64)
    expect(listed.slice(0, 2).map((entry) => entry.replica)).toEqual(["legacy-plain", "legacy-enforcing"])
    expect(listed.slice(2).map((entry) => entry.replica)).toEqual(pollers.slice(0, 62).map((entry) => entry.replica))
  })

  it("keeps every poller, newest first, when there are no more than 64", () => {
    const pollers = [poller("older", 300, CAPABLE), poller("newer", 10, CAPABLE)]
    expect(listedPollers(pollers).map((entry) => entry.replica)).toEqual(["newer", "older"])
  })
})

describe("managed logging support", () => {
  const poller = (replica: string, ageSeconds: number, capabilities: string[]) => ({
    replica,
    capabilities,
    lastSeenMs: NOW - ageSeconds * 1000,
  })
  const logging = [MANAGED_LOGGING_CAPABILITY]

  it("allows a level when every recent poller advertises managed-logging-v1", () => {
    expect(allRecentPollersSupportLogging([poller("a", 10, logging), poller("b", 60, logging)], NOW)).toBe(true)
  })

  it("refuses while any recent poller lacks it and names that poller", () => {
    const pollers = [poller("a", 10, logging), poller("b", 60, [DEVICE_ENFORCEMENT_CAPABILITY])]
    expect(allRecentPollersSupportLogging(pollers, NOW)).toBe(false)
    expect(pollersMissingManagedLogging(pollers, NOW).map((entry) => entry.replica)).toEqual(["b"])
  })

  it("ignores pollers outside the window, and allows with no pollers or no Redis", () => {
    const stale = poller("old", GATEWAY_POLLER_TTL_SECONDS + 5, [])
    expect(allRecentPollersSupportLogging([stale], NOW)).toBe(true)
    expect(allRecentPollersSupportLogging([], NOW)).toBe(true)
    expect(allRecentPollersSupportLogging(null, NOW)).toBe(true)
  })
})
