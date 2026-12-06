import { beforeEach, describe, expect, it, mock } from "bun:test"
import { DeviceConfigEvents } from "@vindcom/platform-core/device-api/config-events"

const published: Array<{ channel: string; payload: string }> = []
const loggedErrors: Array<{ message: string; context: Record<string, unknown> | undefined }> = []
let publishFailure: Error | null = null

mock.module("./redis", () => ({
  getCommandClient: async () => ({
    publish: async (channel: string, payload: string) => {
      if (publishFailure) throw publishFailure
      published.push({ channel, payload })
      return 1
    },
  }),
}))

mock.module("./server-logger", () => ({
  logger: {
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: (message: string, context?: Record<string, unknown>) => loggedErrors.push({ message, context }),
  },
}))

const { ConfigPublisher } = await import("./config-publisher")

beforeEach(() => {
  published.length = 0
  loggedErrors.length = 0
  publishFailure = null
})

describe("ConfigPublisher.publishConfigChanged", () => {
  it("publishes the device API config change event on the tenant channel", async () => {
    await ConfigPublisher.publishConfigChanged("tenant-a", "policies")
    expect(published).toHaveLength(1)
    expect(published[0]?.channel).toBe("config:changed:tenant-a")
    const event = DeviceConfigEvents.ConfigChanged.parse(JSON.parse(published[0]?.payload ?? "{}"))
    expect(event.source).toBe("policies")
    expect(event.changedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  })

  it("publishes nothing for a source outside the contract", async () => {
    await ConfigPublisher.publishConfigChanged("tenant-a", "not a source")
    expect(published).toEqual([])
  })
})

describe("ConfigPublisher publish failures", () => {
  it("logs a config change publish failure at error with the error object", async () => {
    const failure = new Error("redis unavailable")
    publishFailure = failure
    await ConfigPublisher.publishConfigChanged("tenant-a", "policies")
    expect(loggedErrors).toHaveLength(1)
    expect(loggedErrors[0]?.context).toMatchObject({
      event: "config_change_publish_failed",
      tenantId: "tenant-a",
      source: "policies",
      error: failure,
    })
  })

  it("logs an identity provider change publish failure at error", async () => {
    publishFailure = new Error("redis unavailable")
    await ConfigPublisher.publishIdentityProviderChanged()
    expect(loggedErrors).toHaveLength(1)
    expect(loggedErrors[0]?.context).toMatchObject({ event: "identity_provider_change_publish_failed" })
  })
})
