import { afterAll, describe, expect, it, mock } from "bun:test"

let mockGatewayUrl = "https://gateway.corp.example"

import * as __actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({
  ...__actualEnv,
  env: () => ({ GATEWAY_URL: mockGatewayUrl }),
}))

const { gatewayChatBaseUrl } = await import("./gateway-chat-url")

describe("gatewayChatBaseUrl", () => {
  it("appends /v1 to the console's GATEWAY_URL", () => {
    mockGatewayUrl = "https://gateway.corp.example"
    expect(gatewayChatBaseUrl()).toBe("https://gateway.corp.example/v1")
  })

  it("uses an internal http address as given", () => {
    mockGatewayUrl = "http://gateway.corp.internal:8787"
    expect(gatewayChatBaseUrl()).toBe("http://gateway.corp.internal:8787/v1")
  })
})

afterAll(() => {
  mock.restore()
})
