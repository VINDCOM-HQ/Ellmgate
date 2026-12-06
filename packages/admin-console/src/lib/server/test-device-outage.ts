import { existsSync } from "node:fs"
import { testBuildGateOpenedHere } from "@vindcom/admin-console-core/test-build-gate"
import { apiErrorResponse } from "#lib/server/api-utils.ts"

declare const __ELLMGATE_TEST_CLOCK_BUILD__: boolean | undefined

export const TEST_DEVICE_OUTAGE_FILE_ENV = "ELLMGATE_TEST_DEVICE_OUTAGE_FILE"

export const DEVICE_CONFIG_PATHS: readonly string[] = ["/api/v1/device/config", "/api/v1/device/events"]

export const DEVICE_OUTAGE_RETRY_AFTER_SECONDS = 30

export type DeviceOutageSource = {
  readonly buildGate: () => boolean
  readonly outageFile: () => string | undefined
  readonly fileExists: (path: string) => boolean
}

function testBuildGate(): boolean {
  return (
    typeof __ELLMGATE_TEST_CLOCK_BUILD__ === "boolean" &&
    __ELLMGATE_TEST_CLOCK_BUILD__ === true &&
    testBuildGateOpenedHere()
  )
}

const processSource: DeviceOutageSource = {
  buildGate: testBuildGate,
  outageFile: () => process.env[TEST_DEVICE_OUTAGE_FILE_ENV],
  fileExists: (path) => existsSync(path),
}

export function deviceConfigOutage(pathname: string, source: DeviceOutageSource = processSource): boolean {
  if (!source.buildGate()) return false
  if (!DEVICE_CONFIG_PATHS.includes(pathname)) return false
  const file = source.outageFile()
  return file !== undefined && file.length > 0 && source.fileExists(file)
}

export function deviceOutageResponse(): Response {
  return apiErrorResponse(
    { status: 503, code: "service_unavailable", message: "The admin console is unavailable. Try again later." },
    { "Retry-After": String(DEVICE_OUTAGE_RETRY_AFTER_SECONDS), "Cache-Control": "no-store" },
  )
}

export function testDeviceOutage(pathname: string): Response | null {
  if (
    typeof __ELLMGATE_TEST_CLOCK_BUILD__ === "boolean" &&
    __ELLMGATE_TEST_CLOCK_BUILD__ === true &&
    testBuildGateOpenedHere()
  ) {
    return deviceConfigOutage(pathname) ? deviceOutageResponse() : null
  }
  return null
}
