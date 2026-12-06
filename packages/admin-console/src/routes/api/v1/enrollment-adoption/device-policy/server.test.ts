import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import type { DevicePolicyTelemetry } from "@vindcom/platform-core/schemas/device-policy-telemetry"
import { ApiError } from "#lib/server/api-utils.ts"
import * as actualAuth from "#lib/server/auth.ts"

const TENANT = "a0000000-0000-1000-8000-000000000001"

type Auth = { tenantId: string; userId: string; email: string; roles: string[]; session: null }

let authResult: Auth
let authFailure: ApiError | null
let roleAsked: Array<string | readonly string[]> = []
const calls: Array<{ tenantId: string; window: string }> = []
let report: DevicePolicyTelemetry.Report

function emptyWindow(window: DevicePolicyTelemetry.Window): DevicePolicyTelemetry.WindowSummary {
  return {
    window,
    requests: 0,
    users: 0,
    devices: 0,
    refusedRequests: 0,
    wouldRefuseRequests: 0,
    categories: (["no_assertion", "bad_signature", "revoked", "stale", "not_attested"] as const).map((category) => ({
      category,
      requests: 0,
      users: 0,
      devices: 0,
    })),
  }
}

function sampleReport(window: DevicePolicyTelemetry.Window): DevicePolicyTelemetry.Report {
  return {
    generatedAt: "2027-02-01T12:00:00.000Z",
    mode: "report",
    windows: [emptyWindow("24h"), emptyWindow("7d"), emptyWindow("30d")],
    top: {
      window,
      devices: [
        {
          enrollmentId: "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f",
          requests: 4,
          users: 1,
          lastSeenAt: "2027-02-01T11:00:00.000Z",
          categories: ["not_attested"],
          status: "active",
          reportedHostname: "LAPTOP-1",
          possibleClone: false,
        },
      ],
      clients: [{ issuer: "enterprise", clientId: "ellmgate-tui", requests: 4, users: 1 }],
      flags: { scannedDevices: 1, cloneSuspectedDevices: 0, unenrolledDevices: 0 },
    },
    safeToEnforce: {
      state: "not_safe",
      minimumDays: 7,
      reportSince: "2027-01-20T12:00:00.000Z",
      observedDays: 12,
      gatewayWouldRefuseUsers: 1,
      gatewayWouldRefuseRequests: 4,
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
    },
  }
}

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireRole: async (_request: Request, role: string | readonly string[]) => {
    roleAsked.push(role)
    if (authFailure) throw authFailure
    return authResult
  },
}))
mock.module("#lib/server/enrollment/device-policy-telemetry.ts", () => ({
  devicePolicyTelemetry: async (tenantId: string, _now: Date, window: DevicePolicyTelemetry.Window) => {
    calls.push({ tenantId, window })
    return report
  },
}))
let rateAllowed = true
const rateCalls: Array<Record<string, unknown>> = []
mock.module("#lib/server/enrollment/rate-limits.ts", () => ({
  allowEnrollmentRequest: async (action: string, keys: Record<string, unknown>) => {
    rateCalls.push({ action, ...keys })
    return rateAllowed
  },
}))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}))

const route = await import("./+server")
const { devicePolicyReports } = await import("#lib/server/enrollment/device-policy-report-cache.ts")

async function get(query = "", cookie?: string): Promise<Response> {
  const url = new URL(`https://console.example.com/api/v1/enrollment-adoption/device-policy${query}`)
  const headers = new Headers()
  if (cookie) headers.set("cookie", cookie)
  return route.GET({ request: new Request(url, { headers }), url } as never)
}

beforeEach(() => {
  authResult = {
    tenantId: TENANT,
    userId: "local:admin@example.test",
    email: "a@example.test",
    roles: ["admin"],
    session: null,
  }
  authFailure = null
  roleAsked = []
  calls.length = 0
  report = sampleReport("7d")
  rateAllowed = true
  rateCalls.length = 0
  devicePolicyReports.forget()
})

afterAll(() => mock.restore())

describe("GET /api/v1/enrollment-adoption/device-policy", () => {
  it("answers 401 without authentication and 403 without the admin role, before reading anything", async () => {
    for (const status of [401, 403]) {
      authFailure = new ApiError(status, "denied")
      const res = await get("?window=24h")
      expect(res.status).toBe(status)
    }
    expect(calls).toEqual([])
    expect(
      roleAsked.every((role) => JSON.stringify(role) === JSON.stringify(["manage_devices", "view_configuration"])),
    ).toBe(true)
  })

  it("answers 429 once an admin has asked too often, after authentication and before reading anything", async () => {
    rateAllowed = false
    const res = await get("?window=7d")
    expect(res.status).toBe(429)
    expect(res.headers.get("cache-control")).toBe("no-store")
    expect(res.headers.get("retry-after")).toBe("60")
    expect(calls).toEqual([])
    expect(rateCalls).toEqual([{ action: "device-policy-report", subject: "local:admin@example.test", global: true }])
    rateCalls.length = 0
    authFailure = new ApiError(401, "denied")
    expect((await get()).status).toBe(401)
    expect(rateCalls).toEqual([])
  })

  it("serves a cached report for a tenant and window for up to a minute", async () => {
    expect((await get("?window=7d")).status).toBe(200)
    expect((await get("?window=7d")).status).toBe(200)
    expect(calls).toEqual([{ tenantId: TENANT, window: "7d" }])
    report = sampleReport("24h")
    expect((await get("?window=24h")).status).toBe(200)
    expect(calls).toEqual([
      { tenantId: TENANT, window: "7d" },
      { tenantId: TENANT, window: "24h" },
    ])
  })

  it("serves GET only, so a cross-site POST, PUT or DELETE never reaches a handler", () => {
    expect(Object.keys(route).filter((name) => /^[A-Z]+$/.test(name))).toEqual(["GET"])
  })

  it("reports the caller's deployment tenant for the default seven-day window, without caching", async () => {
    const res = await get()
    expect(res.status).toBe(200)
    expect(res.headers.get("cache-control")).toBe("no-store")
    expect(calls).toEqual([{ tenantId: TENANT, window: "7d" }])
    const body = (await res.json()) as { data: DevicePolicyTelemetry.Report }
    expect(body.data.safeToEnforce.state).toBe("not_safe")
    expect(body.data.top.clients[0]?.clientId).toBe("ellmgate-tui")
  })

  it.each(["24h", "7d", "30d"])("accepts the %s window", async (window) => {
    report = sampleReport(window as DevicePolicyTelemetry.Window)
    expect((await get(`?window=${window}`)).status).toBe(200)
    expect(calls.at(-1)?.window).toBe(window)
  })

  it.each([
    ["an unknown window", "?window=1y"],
    ["an empty window", "?window="],
    ["an unknown parameter", "?window=7d&tenantId=b0000000-0000-1000-8000-000000000002"],
    ["a repeated parameter", "?window=24h&window=30d"],
    ["markup in the window", "?window=%3Cscript%3E"],
  ])("refuses %s with 400 before reading anything", async (_name, query) => {
    const res = await get(query)
    expect(res.status).toBe(400)
    expect(await res.text()).not.toContain("<script>")
    expect(calls).toEqual([])
  })

  it("never lets a query parameter choose the tenant", async () => {
    await get("?window=30d")
    expect(calls).toEqual([{ tenantId: TENANT, window: "30d" }])
  })

  it("answers 500 without detail when the report breaks its own contract", async () => {
    report = { ...sampleReport("7d"), windows: [] }
    const res = await get()
    expect(res.status).toBe(500)
    const text = await res.text()
    expect(text).not.toContain("windows")
  })
})
