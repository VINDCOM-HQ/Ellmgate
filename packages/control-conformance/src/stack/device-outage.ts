import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

export const DEVICE_OUTAGE_ENV = "ELLMGATE_TEST_DEVICE_OUTAGE_FILE"

export type DeviceRoutesState = "down" | "up"

export function deviceOutageFile(stateDir: string): string {
  return join(stateDir, "clock", "console-device-outage")
}

export function deviceOutageEnv(stateDir: string): Readonly<Record<string, string>> {
  return { [DEVICE_OUTAGE_ENV]: deviceOutageFile(stateDir) }
}

export function setDeviceOutage(file: string, state: DeviceRoutesState): void {
  if (state === "up") {
    rmSync(file, { force: true })
    return
  }
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, "down\n")
}
