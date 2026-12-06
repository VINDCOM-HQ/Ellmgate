import { beforeEach, describe, expect, it, mock } from "bun:test"
import { DeviceConfigEvents } from "@vindcom/platform-core/device-api/config-events"

const published: Array<{ channel: string; payload: string }> = []

mock.module("./redis", () => ({
  getCommandClient: async () => ({
    publish: async (channel: string, payload: string) => {
      published.push({ channel, payload })
      return 1
    },
  }),
}))

const { announceLicenseChange, LICENSE_CONFIG_SOURCE } = await import("./license-change")

beforeEach(() => {
  published.length = 0
})

describe("announceLicenseChange", () => {
  it("tells the tenant's agents to fetch their config again", async () => {
    await announceLicenseChange("tenant-a")
    expect(published).toHaveLength(1)
    expect(published[0]?.channel).toBe("config:changed:tenant-a")
    const event = DeviceConfigEvents.ConfigChanged.parse(JSON.parse(published[0]?.payload ?? "{}"))
    expect(event.source).toBe(LICENSE_CONFIG_SOURCE)
  })
})
