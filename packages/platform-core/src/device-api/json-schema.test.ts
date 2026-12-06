import { describe, expect, it } from "bun:test"
import { DeviceApiJsonSchema } from "./json-schema"

const CHECKED_IN = new URL(`../../test/fixtures/device-api/${DeviceApiJsonSchema.FILE_NAME}`, import.meta.url)
const WRITE_ENV = "ELLMGATE_WRITE_DEVICE_API_SCHEMA"

describe("device API JSON Schema", () => {
  it("matches the checked-in emission", async () => {
    const generated = DeviceApiJsonSchema.text()
    if (process.env[WRITE_ENV] === "1") await Bun.write(CHECKED_IN, generated)
    const checkedIn = (await Bun.file(CHECKED_IN).text()).replaceAll("\r\n", "\n")
    expect(checkedIn).toBe(generated)
  })

  it("closes every object to unknown fields", () => {
    const text = DeviceApiJsonSchema.text()
    expect(text).toContain('"additionalProperties": false')
    expect(text).not.toContain('"additionalProperties": true')
  })
})
