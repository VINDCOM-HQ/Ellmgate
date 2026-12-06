import { describe, expect, it } from "bun:test"
import { DevicePolicyTelemetry } from "@vindcom/platform-core/schemas/device-policy-telemetry"
import {
  columnName,
  count,
  summariseClients,
  summariseDevices,
  summariseWindows,
  type DeviceInfo,
  type TopDeviceRow,
} from "./device-policy-telemetry-summary"

const DEVICE_A = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const DEVICE_B = "7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d"

describe("count", () => {
  it("reads Postgres numeric strings and clamps anything unusable to zero", () => {
    expect(count("42")).toBe(42)
    expect(count(7n)).toBe(7)
    expect(count(3.9)).toBe(3)
    expect(count(null)).toBe(0)
    expect(count("-1")).toBe(0)
    expect(count("abc")).toBe(0)
  })
})

describe("summariseWindows", () => {
  it("returns every window with every category, zero-filled", () => {
    const rows = [
      {
        category: "no_assertion",
        [columnName("24h", "requests")]: "12",
        [columnName("24h", "users")]: "2",
        [columnName("24h", "devices")]: "0",
        [columnName("7d", "requests")]: "40",
        [columnName("7d", "users")]: "5",
        [columnName("7d", "devices")]: "0",
        [columnName("30d", "requests")]: "90",
        [columnName("30d", "users")]: "9",
        [columnName("30d", "devices")]: "0",
      },
      { category: "something_else", [columnName("24h", "requests")]: "999" },
    ]
    const totals = {
      [columnName("24h", "requests")]: "12",
      [columnName("24h", "users")]: "2",
      [columnName("24h", "refused")]: "0",
      [columnName("24h", "wouldRefuse")]: "12",
      [columnName("7d", "requests")]: "40",
    }
    const windows = summariseWindows(rows, totals)
    expect(windows.map((w) => w.window)).toEqual(["24h", "7d", "30d"])
    const day = windows[0]
    expect(day?.requests).toBe(12)
    expect(day?.wouldRefuseRequests).toBe(12)
    expect(day?.categories.map((c) => c.category)).toEqual([
      "no_assertion",
      "bad_signature",
      "revoked",
      "stale",
      "not_attested",
    ])
    expect(day?.categories[0]).toEqual({ category: "no_assertion", requests: 12, users: 2, devices: 0 })
    expect(day?.categories[1]).toEqual({ category: "bad_signature", requests: 0, users: 0, devices: 0 })
    expect(windows[2]?.requests).toBe(0)
    for (const window of windows) expect(DevicePolicyTelemetry.WindowSummary.safeParse(window).success).toBe(true)
  })

  it("is all zeros without data", () => {
    const windows = summariseWindows([], undefined)
    expect(windows.every((w) => w.requests === 0 && w.categories.every((c) => c.requests === 0))).toBe(true)
  })
})

describe("summariseDevices", () => {
  const row = (enrollmentId: string, requests: number, categories: string[] | null): TopDeviceRow => ({
    enrollmentId,
    requests,
    users: 1,
    lastSeenAt: new Date("2027-01-15T08:00:00.000Z"),
    categories,
  })

  it("joins activation status, hostname and the clone flag and counts the flags", () => {
    const devices = new Map<string, DeviceInfo>([
      [DEVICE_A, { status: "active", hostname: "LAPTOP-1" }],
      [DEVICE_B, { status: "unenrolled", hostname: null }],
    ])
    const result = summariseDevices(
      [row(DEVICE_A, 30, ["not_attested", "no_assertion", "bogus"]), row(DEVICE_B, 3, null)],
      devices,
      new Set([DEVICE_A]),
    )
    expect(result.devices[0]).toEqual({
      enrollmentId: DEVICE_A,
      requests: 30,
      users: 1,
      lastSeenAt: "2027-01-15T08:00:00.000Z",
      categories: ["no_assertion", "not_attested"],
      status: "active",
      reportedHostname: "LAPTOP-1",
      possibleClone: true,
    })
    expect(result.devices[1]?.status).toBe("unenrolled")
    expect(result.flags).toEqual({ scannedDevices: 2, cloneSuspectedDevices: 1, unenrolledDevices: 1 })
    for (const device of result.devices) expect(DevicePolicyTelemetry.TopDevice.safeParse(device).success).toBe(true)
  })

  it("marks a device the console does not know as unknown and keeps only the top ten", () => {
    const rows = Array.from({ length: 25 }, (_, index) =>
      row(`00000000-0000-4000-8000-${String(index).padStart(12, "0")}`, 100 - index, ["revoked"]),
    )
    const result = summariseDevices(rows, new Map(), new Set())
    expect(result.devices).toHaveLength(DevicePolicyTelemetry.TOP_LIMIT)
    expect(result.devices[0]?.status).toBe("unknown")
    expect(result.devices[0]?.reportedHostname).toBeNull()
    expect(result.flags.scannedDevices).toBe(25)
  })

  it("bounds a long reported hostname", () => {
    const result = summariseDevices(
      [row(DEVICE_A, 1, [])],
      new Map([[DEVICE_A, { status: "active", hostname: "h".repeat(400) } as const]]),
      new Set(),
    )
    expect(result.devices[0]?.reportedHostname).toHaveLength(255)
  })
})

describe("summariseClients", () => {
  it("drops client rows outside the wire contract", () => {
    const clients = summariseClients([
      { issuer: "enterprise", clientId: "ellmgate-tui", requests: "9", users: "2" },
      { issuer: "local", clientId: "has space", requests: "5", users: "1" },
      { issuer: "other", clientId: "ellmgate-tui", requests: "5", users: "1" },
      { issuer: null, clientId: null, requests: "5", users: "1" },
    ])
    expect(clients).toEqual([{ issuer: "enterprise", clientId: "ellmgate-tui", requests: 9, users: 2 }])
  })
})
