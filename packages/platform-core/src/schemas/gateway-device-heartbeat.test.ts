import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { GatewayDeviceHeartbeat } from "./gateway-device-heartbeat"

const SHARED = JSON.parse(
  readFileSync(path.join(import.meta.dir, "../../test/fixtures/enrollment/gateway-device-heartbeat.json"), "utf8"),
) as {
  reportingVersion: number
  maxCounter: number
  maxInstanceIdLength: number
  maxGatewayVersionLength: number
  valid: Array<{ name: string; heartbeat: unknown }>
  invalid: Array<{ name: string; heartbeat: unknown }>
}

describe("GatewayDeviceHeartbeat shared fixture", () => {
  it("names the same reporting version and bounds as the schema", () => {
    expect(GatewayDeviceHeartbeat.REPORTING_VERSION).toBe(SHARED.reportingVersion)
    expect(GatewayDeviceHeartbeat.MAX_COUNTER).toBe(SHARED.maxCounter)
    expect(GatewayDeviceHeartbeat.MAX_INSTANCE_ID_LENGTH).toBe(SHARED.maxInstanceIdLength)
    expect(GatewayDeviceHeartbeat.MAX_GATEWAY_VERSION_LENGTH).toBe(SHARED.maxGatewayVersionLength)
  })

  it.each(SHARED.valid.map((c) => [c.name, c.heartbeat]))("accepts %s", (_name, heartbeat) => {
    expect(GatewayDeviceHeartbeat.Heartbeat.safeParse(heartbeat).success).toBe(true)
  })

  it.each(SHARED.invalid.map((c) => [c.name, c.heartbeat]))("refuses %s", (_name, heartbeat) => {
    expect(GatewayDeviceHeartbeat.Heartbeat.safeParse(heartbeat).success).toBe(false)
  })
})

describe("GatewayDeviceHeartbeat helpers", () => {
  const valid = GatewayDeviceHeartbeat.Heartbeat.parse(SHARED.valid[0]?.heartbeat)

  it("sums the dropped records across causes", () => {
    expect(GatewayDeviceHeartbeat.droppedRecords(valid)).toBe(2)
  })

  it("treats a reporting version below the current one as predating the reporting", () => {
    expect(GatewayDeviceHeartbeat.predatesReporting(valid.reportingVersion)).toBe(false)
    expect(GatewayDeviceHeartbeat.predatesReporting(GatewayDeviceHeartbeat.REPORTING_VERSION - 1)).toBe(true)
  })

  it("accepts an instance id at the cap and refuses one past it", () => {
    const at = { ...valid, instanceId: "i".repeat(GatewayDeviceHeartbeat.MAX_INSTANCE_ID_LENGTH) }
    const past = { ...valid, instanceId: "i".repeat(GatewayDeviceHeartbeat.MAX_INSTANCE_ID_LENGTH + 1) }
    expect(GatewayDeviceHeartbeat.Heartbeat.safeParse(at).success).toBe(true)
    expect(GatewayDeviceHeartbeat.Heartbeat.safeParse(past).success).toBe(false)
  })

  it("accepts a window carried through a long outage and refuses one longer than 30 days", () => {
    const outage = { ...valid, windowStart: "2027-01-12T08:00:00.000Z" }
    expect(GatewayDeviceHeartbeat.Heartbeat.safeParse(outage).success).toBe(true)
    const long = { ...valid, windowStart: "2026-12-15T08:09:59.000Z" }
    expect(GatewayDeviceHeartbeat.Heartbeat.safeParse(long).success).toBe(false)
  })

  it("names the capability a gateway that sends heartbeats advertises", () => {
    expect(GatewayDeviceHeartbeat.HEARTBEAT_CAPABILITY).toBe("device-refusal-heartbeat-v1")
  })
})
