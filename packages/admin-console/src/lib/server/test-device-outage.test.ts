import { describe, expect, it } from "bun:test"
import { writeFileSync } from "node:fs"
import path from "node:path"
import { createScratchDirSync, removeScratchDirSync } from "@vindcom/platform-core/testing/scratch-dir"
import {
  DEVICE_CONFIG_PATHS,
  DEVICE_OUTAGE_RETRY_AFTER_SECONDS,
  type DeviceOutageSource,
  deviceConfigOutage,
  deviceOutageResponse,
  TEST_DEVICE_OUTAGE_FILE_ENV,
  testDeviceOutage,
} from "./test-device-outage"

function source(input: { gate: boolean; file?: string; exists: boolean }): DeviceOutageSource {
  return { buildGate: () => input.gate, outageFile: () => input.file, fileExists: () => input.exists }
}

describe("test device outage", () => {
  it("answers only the device configuration routes while the outage file exists in a test build", () => {
    const down = source({ gate: true, file: "/state/clock/console-device-outage", exists: true })
    for (const path of DEVICE_CONFIG_PATHS) expect(deviceConfigOutage(path, down)).toBe(true)
    expect(deviceConfigOutage("/api/v1/device/heartbeats", down)).toBe(false)
    expect(deviceConfigOutage("/api/v1/device/bootstrap", down)).toBe(false)
    expect(deviceConfigOutage("/api/oidc/token", down)).toBe(false)
    expect(deviceConfigOutage("/api/v1/device/config/", down)).toBe(false)
  })

  it("never applies without the test build gate, without a named file or once the file is gone", () => {
    const path = "/api/v1/device/config"
    expect(deviceConfigOutage(path, source({ gate: false, file: "/f", exists: true }))).toBe(false)
    expect(deviceConfigOutage(path, source({ gate: true, file: undefined, exists: true }))).toBe(false)
    expect(deviceConfigOutage(path, source({ gate: true, file: "", exists: true }))).toBe(false)
    expect(deviceConfigOutage(path, source({ gate: true, file: "/f", exists: false }))).toBe(false)
  })

  it("is closed in an ordinary build, so the console never answers 503 for it", () => {
    expect(testDeviceOutage("/api/v1/device/config")).toBeNull()
  })

  it("stays closed when a polluted Object.prototype carries the build gate and the outage file exists", () => {
    const scratch = createScratchDirSync("ellmgate-device-outage-gate")
    const prototype = Object.prototype as Record<string, unknown>
    try {
      const file = path.join(scratch.path, "console-device-outage")
      writeFileSync(file, "")
      process.env[TEST_DEVICE_OUTAGE_FILE_ENV] = file
      prototype.__ELLMGATE_TEST_CLOCK_BUILD__ = true
      expect(testDeviceOutage("/api/v1/device/config")).toBeNull()
      Reflect.set(globalThis, "__ELLMGATE_TEST_CLOCK_BUILD__", "true")
      expect(testDeviceOutage("/api/v1/device/config")).toBeNull()
      Reflect.set(globalThis, "__ELLMGATE_TEST_CLOCK_BUILD__", true)
      expect(testDeviceOutage("/api/v1/device/config")?.status).toBe(503)
    } finally {
      Reflect.deleteProperty(prototype, "__ELLMGATE_TEST_CLOCK_BUILD__")
      Reflect.deleteProperty(globalThis, "__ELLMGATE_TEST_CLOCK_BUILD__")
      delete process.env[TEST_DEVICE_OUTAGE_FILE_ENV]
      removeScratchDirSync(scratch)
    }
  })

  it("answers 503 service_unavailable with a retry hint, the way an unreachable console looks to a device", async () => {
    const response = deviceOutageResponse()
    expect(response.status).toBe(503)
    expect(response.headers.get("retry-after")).toBe(String(DEVICE_OUTAGE_RETRY_AFTER_SECONDS))
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = (await response.json()) as { error: { code: string; status: number } }
    expect(body.error.code).toBe("service_unavailable")
    expect(body.error.status).toBe(503)
  })
})
