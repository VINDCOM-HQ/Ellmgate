import { afterAll, describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { createScratchDirSync, removeScratchDirSync } from "@vindcom/platform-core/testing/scratch-dir"
import { DEVICE_OUTAGE_ENV, deviceOutageEnv, deviceOutageFile, setDeviceOutage } from "./device-outage"

const scratch = createScratchDirSync("conformance-device-outage")
const dir = scratch.path

afterAll(() => removeScratchDirSync(scratch))

describe("console device route outage file", () => {
  it("lives in the stack clock folder and is handed to the console by name", () => {
    expect(deviceOutageFile(dir)).toBe(join(dir, "clock", "console-device-outage"))
    expect(deviceOutageEnv(dir)).toEqual({ [DEVICE_OUTAGE_ENV]: join(dir, "clock", "console-device-outage") })
  })

  it("exists only while the routes are down, and bringing them up twice is harmless", () => {
    const file = deviceOutageFile(dir)
    setDeviceOutage(file, "down")
    expect(readFileSync(file, "utf8")).toBe("down\n")
    setDeviceOutage(file, "up")
    expect(existsSync(file)).toBe(false)
    setDeviceOutage(file, "up")
    expect(existsSync(file)).toBe(false)
  })
})
